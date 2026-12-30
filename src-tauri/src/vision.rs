//! Ce que macOS voit dans une image (framework Vision), sur ce Mac et sans internet : contenu,
//! texte, codes, visages, note de beauté et empreinte de ressemblance ; la netteté est calculée ici.
//!
//! Tout part d'une image déjà ouverte : la même que celle de la vignette (voir analysis.rs).

use serde::{Deserialize, Serialize};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

/// Plus grand côté de l'image analysée : assez pour lire un panneau, quatre fois moins à décoder
/// qu'une photo entière.
pub const ANALYSIS_SIZE: u32 = 1536;
/// Étiquettes gardées par photo, de la plus sûre à la moins sûre.
const MAX_LABELS: usize = 24;
/// En dessous, une étiquette n'apprend rien, sauf si Apple la dit sûre.
const MIN_CONFIDENCE: f32 = 0.1;
/// Attente avant de redemander une lecture de texte qui a échoué.
const RETRY_DELAY: Duration = Duration::from_millis(500);
/// Texte gardé par photo : au-delà, c'est une page entière et le début suffit à la retrouver.
const MAX_TEXT_CHARS: usize = 8000;

/// Visage trouvé : cadre de 0 à 1 depuis le coin en haut à gauche, et qualité de la prise de vue
/// (0 à 1). On sait qu'il y a un visage, pas à qui il est.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Face {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub quality: f32,
}

/// Ce que montre la photo, dit par un mot d'Apple (en anglais). Les moins sûrs sont gardés aussi :
/// la recherche choisira son seuil sans avoir à revoir les photos.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Label {
    pub name: String,
    pub confidence: f32,
    /// 2 : juste neuf fois sur dix selon Apple ; 1 : sept fois sur dix ; 0 : simple piste.
    pub trust: u8,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Findings {
    pub labels: Vec<Label>,
    /// `None` : la lecture du texte a échoué, elle est à refaire ; vide : pas de texte.
    pub text: Option<String>,
    /// Texte pas demandé (réglage) : `text` est vide, sans que ce soit un échec.
    pub text_skipped: bool,
    /// Contenu des codes QR et des codes-barres.
    pub codes: Vec<String>,
    pub faces: Vec<Face>,
    /// Note de beauté, de -1 à 1 (macOS 15 au moins).
    pub beauty: Option<f32>,
    /// Image « utilitaire » : capture d'écran, reçu, document (macOS 15 au moins).
    pub utility: Option<bool>,
    /// Netteté de la partie la plus nette de l'image ; se compare d'une photo à l'autre.
    pub sharpness: f32,
    /// Empreinte de ressemblance, ramenée à une longueur de 1.
    pub print: Vec<f32>,
}

/// Ramène un vecteur à une longueur de 1 ; vide s'il ne contient rien d'exploitable.
fn normalized(mut values: Vec<f32>) -> Vec<f32> {
    let length = values.iter().map(|value| value * value).sum::<f32>().sqrt();
    if !length.is_finite() || length <= f32::EPSILON {
        return Vec::new();
    }
    values.iter_mut().for_each(|value| *value /= length);
    values
}

/// Netteté : contraste entre pixels voisins (laplacien), mesuré par carrés. On garde le
/// troisième carré le plus net plutôt que la moyenne : un portrait à fond flou ne passe pas pour
/// raté, et un seul carré (date incrustée, logo) ne suffit pas à rendre nette une photo floue.
fn sharpness(gray: &[u8], width: usize, height: usize) -> f32 {
    const TILES: usize = 8;
    if width < TILES * 3 || height < TILES * 3 || gray.len() < width * height {
        return 0.0;
    }
    let mut scores = Vec::with_capacity(TILES * TILES);
    for row in 0..TILES {
        for column in 0..TILES {
            let (left, right) = (
                (column * width / TILES).max(1),
                ((column + 1) * width / TILES).min(width - 1),
            );
            let (top, bottom) = (
                (row * height / TILES).max(1),
                ((row + 1) * height / TILES).min(height - 1),
            );
            let (mut sum, mut squares, mut count) = (0.0f64, 0.0f64, 0.0f64);
            for y in top..bottom {
                for x in left..right {
                    let at = y * width + x;
                    let edge = 4 * i32::from(gray[at])
                        - i32::from(gray[at - 1])
                        - i32::from(gray[at + 1])
                        - i32::from(gray[at - width])
                        - i32::from(gray[at + width]);
                    let edge = f64::from(edge);
                    sum += edge;
                    squares += edge * edge;
                    count += 1.0;
                }
            }
            let mean = sum / count;
            scores.push((squares / count - mean * mean).max(0.0).sqrt() as f32);
        }
    }
    scores.sort_by(f32::total_cmp);
    scores[scores.len() - 3]
}

#[cfg(target_os = "macos")]
pub use mac::{analyse, engine_version};

/// Lance MetaMap sans fenêtre, le temps de préparer la lecture du texte (`prepare_text_reader`).
pub const PREPARE_TEXT_READER: &str = "--preparer-lecture-du-texte";
const PREPARATION_TRIES: usize = 4;
const PREPARATION_PATIENCE: Duration = Duration::from_secs(120);

/// La lecture du texte ne marche pas pour ce lancement : inutile de l'essayer sur chaque photo.
static TEXT_READER_DOWN: AtomicBool = AtomicBool::new(false);
static TEXT_FAILURES: AtomicU32 = AtomicU32::new(0);
const MAX_TEXT_FAILURES: u32 = 10;

/// Après dix échecs de suite, on n'essaie plus jusqu'au prochain lancement.
fn note_text_reading(worked: bool) {
    if worked {
        TEXT_FAILURES.store(0, Ordering::Relaxed);
    } else if TEXT_FAILURES.fetch_add(1, Ordering::Relaxed) + 1 >= MAX_TEXT_FAILURES {
        TEXT_READER_DOWN.store(true, Ordering::Relaxed);
    }
}

/// Prépare la lecture du texte avant la première photo ; une seule fois par lancement, tous les
/// fils attendent.
///
/// La première fois qu'une application lit du texte, macOS compile ses modèles pour elle (une
/// demi-minute). Le programme qui a déclenché cette compilation n'arrive ensuite plus à lire quoi
/// que ce soit, jusqu'à sa fermeture (« CRImageReaderError 1 », macOS 27.2). C'est donc un autre
/// programme qui s'en charge : MetaMap elle-même, relancée sans fenêtre, autant de fois qu'il faut.
pub fn wait_for_text_reader() {
    static READY: OnceLock<()> = OnceLock::new();
    READY.get_or_init(|| {
        let ready = cfg!(test) || (0..PREPARATION_TRIES).any(|_| prepared_elsewhere());
        TEXT_READER_DOWN.store(!ready, Ordering::Relaxed);
    });
}

fn prepared_elsewhere() -> bool {
    let child = std::env::current_exe().and_then(|program| {
        Command::new(program)
            .arg(PREPARE_TEXT_READER)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
    });
    let Ok(mut child) = child else {
        return false;
    };
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if start.elapsed() < PREPARATION_PATIENCE => {
                std::thread::sleep(Duration::from_millis(200));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// Dans le programme relancé : vrai si le texte se lit plusieurs fois de suite, à des tailles
/// différentes.
pub fn prepare_text_reader() -> bool {
    [8.0, 5.0, 14.0, 8.0].into_iter().all(reads_text)
}

#[cfg(target_os = "macos")]
use mac::reads_text;

#[cfg(not(target_os = "macos"))]
fn reads_text(_dot: f64) -> bool {
    true
}

#[cfg(not(target_os = "macos"))]
pub fn engine_version() -> i64 {
    0
}

#[cfg(not(target_os = "macos"))]
pub fn analyse(_image: &(), _read_text: bool) -> Result<Findings, String> {
    Err("Vision n’existe que sur Mac".into())
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use objc2::AnyThread;
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::AnyClass;
    use objc2_core_foundation::{CFRetained, CGPoint, CGRect, CGSize};
    use objc2_core_graphics::{
        CGBitmapContextCreate, CGBitmapContextCreateImage, CGColorSpace, CGContext, CGImage,
        CGImageAlphaInfo, CGImageByteOrderInfo, kCGColorSpaceSRGB,
    };
    use objc2_core_video::{
        CVAttachmentMode, CVPixelBuffer, CVPixelBufferCreate, CVPixelBufferGetBaseAddress,
        CVPixelBufferGetBytesPerRow, CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags,
        CVPixelBufferUnlockBaseAddress, kCVImageBufferCGColorSpaceKey, kCVPixelFormatType_32BGRA,
    };
    use objc2_foundation::{NSArray, NSDictionary, NSString};
    use objc2_vision::{
        VNCalculateImageAestheticsScoresRequest, VNClassifyImageRequest, VNDetectBarcodesRequest,
        VNDetectFaceCaptureQualityRequest, VNElementType, VNFeaturePrintObservation,
        VNGenerateImageFeaturePrintRequest, VNImageRequestHandler, VNRecognizeTextRequest,
        VNRequest, VNRequestTextRecognitionLevel,
    };
    use std::ptr::NonNull;

    /// La note de beauté n'existe qu'à partir de macOS 15 ; le reste marche dès macOS 13.
    fn has_beauty() -> bool {
        AnyClass::get(c"VNCalculateImageAestheticsScoresRequest").is_some()
    }

    /// Change quand macOS apporte une nouvelle empreinte (deux versions ne se comparent pas) ou la
    /// note de beauté : les photos déjà vues sont alors à revoir.
    pub fn engine_version() -> i64 {
        // SAFETY : création d'une requête et lecture de son numéro.
        let print = unsafe { VNGenerateImageFeaturePrintRequest::new().revision() };
        print as i64 * 10 + i64::from(has_beauty())
    }

    /// L'image, recopiée dans une zone de mémoire à nous (bleu, vert, rouge, un octet inutilisé), sur
    /// fond blanc et en couleurs ordinaires (sRGB). Donner l'image telle quelle à Vision lui ferait
    /// garder une copie de plusieurs Mo par photo, jamais rendue.
    pub(super) fn pixels_of(image: &CGImage) -> Option<(CFRetained<CVPixelBuffer>, f32)> {
        let (width, height) = (CGImage::width(Some(image)), CGImage::height(Some(image)));
        let mut created = std::ptr::null_mut();
        // SAFETY : `created` reçoit une image retenue, reprise juste après ; pas d'attributs.
        let buffer = unsafe {
            CVPixelBufferCreate(
                None,
                width,
                height,
                kCVPixelFormatType_32BGRA,
                None,
                NonNull::from(&mut created),
            );
            CFRetained::from_raw(NonNull::new(created)?)
        };
        // SAFETY : constante de CoreGraphics.
        let space = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }))?;
        let write = CVPixelBufferLockFlags(0);
        // SAFETY : la zone est verrouillée pendant qu'on y dessine et qu'on la lit, avec la largeur
        // de ligne qu'elle annonce ; le contexte est rendu avant de la déverrouiller.
        let sharpness = unsafe {
            if CVPixelBufferLockBaseAddress(&buffer, write) != 0 {
                return None;
            }
            let base = CVPixelBufferGetBaseAddress(&buffer);
            let stride = CVPixelBufferGetBytesPerRow(&buffer);
            let context = CGBitmapContextCreate(
                base,
                width,
                height,
                8,
                stride,
                Some(&space),
                CGImageAlphaInfo::NoneSkipFirst.0 | CGImageByteOrderInfo::Order32Little.0,
            );
            let sharpness = context.map(|context| {
                let area = CGRect::new(
                    CGPoint::new(0.0, 0.0),
                    CGSize::new(width as f64, height as f64),
                );
                CGContext::set_rgb_fill_color(Some(&context), 1.0, 1.0, 1.0, 1.0);
                CGContext::fill_rect(Some(&context), area);
                CGContext::draw_image(Some(&context), area, Some(image));
                drop(context);
                // Le vert porte l'essentiel des détails.
                let bytes = std::slice::from_raw_parts(base.cast::<u8>(), stride * height);
                let green: Vec<u8> = bytes
                    .chunks_exact(stride)
                    .flat_map(|row| row[..width * 4].iter().skip(1).step_by(4).copied())
                    .collect();
                sharpness(&green, width, height)
            });
            CVPixelBufferUnlockBaseAddress(&buffer, write);
            buffer.set_attachment(
                kCVImageBufferCGColorSpaceKey,
                &space,
                CVAttachmentMode::ShouldPropagate,
            );
            sharpness
        }?;
        Some((buffer, sharpness))
    }

    fn print_values(observation: &VNFeaturePrintObservation) -> Vec<f32> {
        // SAFETY : lecture d'une observation rendue par Vision.
        let (kind, bytes) = unsafe { (observation.elementType(), observation.data().to_vec()) };
        let values = if kind == VNElementType::Double {
            bytes
                .as_chunks::<8>()
                .0
                .iter()
                .map(|chunk| f64::from_ne_bytes(*chunk) as f32)
                .collect()
        } else {
            bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|chunk| f32::from_ne_bytes(*chunk))
                .collect()
        };
        normalized(values)
    }

    /// Analyse une image. Erreur : Vision n'a pas pu travailler (ce n'est pas la faute de l'image).
    /// `read_text` : lire aussi le texte, l'étape la plus longue.
    pub fn analyse(image: &CGImage, read_text: bool) -> Result<Findings, String> {
        autoreleasepool(|_| analyse_in_pool(image, read_text))
    }

    /// Le mot « HELLO » en carreaux de `dot` pixels : de quoi faire travailler toute la lecture du texte.
    fn test_word(dot: f64) -> Option<CFRetained<CGImage>> {
        // Une lettre par ligne : sept rangées de cinq carreaux.
        const LETTERS: [[u8; 7]; 5] = [
            [17, 17, 17, 31, 17, 17, 17],
            [31, 16, 16, 30, 16, 16, 31],
            [16, 16, 16, 16, 16, 16, 31],
            [16, 16, 16, 16, 16, 16, 31],
            [14, 17, 17, 17, 17, 17, 14],
        ];
        let (width, height) = ((dot * 40.0) as usize, (dot * 15.0) as usize);
        // SAFETY : constante de CoreGraphics ; sans zone fournie, le contexte gère la sienne.
        unsafe {
            let space = CGColorSpace::with_name(Some(kCGColorSpaceSRGB))?;
            let context = CGBitmapContextCreate(
                std::ptr::null_mut(),
                width,
                height,
                8,
                0,
                Some(&space),
                CGImageAlphaInfo::NoneSkipFirst.0 | CGImageByteOrderInfo::Order32Little.0,
            )?;
            let fill = |gray: f64, x: f64, y: f64, w: f64, h: f64| {
                CGContext::set_rgb_fill_color(Some(&context), gray, gray, gray, 1.0);
                let area = CGRect::new(CGPoint::new(x, y), CGSize::new(w, h));
                CGContext::fill_rect(Some(&context), area);
            };
            fill(1.0, 0.0, 0.0, width as f64, height as f64);
            for (index, letter) in LETTERS.iter().enumerate() {
                for (row, dots) in letter.iter().enumerate() {
                    for column in (0..5).filter(|column| dots & (16 >> column) != 0) {
                        let x = (5 + index * 6 + column) as f64 * dot;
                        let y = (10 - row) as f64 * dot;
                        fill(0.0, x, y, dot, dot);
                    }
                }
            }
            CGBitmapContextCreateImage(Some(&context))
        }
    }

    /// La lecture du texte marche-t-elle maintenant ?
    pub fn reads_text(dot: f64) -> bool {
        autoreleasepool(|_| {
            let Some((pixels, _)) = test_word(dot).and_then(|image| pixels_of(&image)) else {
                return true;
            };
            // SAFETY : image créée ici, sans options.
            let handler = unsafe {
                VNImageRequestHandler::initWithCVPixelBuffer_options(
                    VNImageRequestHandler::alloc(),
                    &pixels,
                    &NSDictionary::new(),
                )
            };
            perform(&handler, &[&text_request(true)]).is_ok()
        })
    }

    #[cfg(test)]
    pub fn read_test_word() -> Option<Findings> {
        analyse(&*test_word(8.0)?, true).ok()
    }

    /// `detect` : laisse macOS reconnaître la langue ; sinon, français et anglais seulement.
    fn text_request(detect: bool) -> Retained<VNRecognizeTextRequest> {
        let text = VNRecognizeTextRequest::new();
        text.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
        text.setRecognitionLanguages(&NSArray::from_retained_slice(
            &["fr-FR", "en-US"].map(NSString::from_str),
        ));
        text.setAutomaticallyDetectsLanguage(detect);
        // SAFETY : simple réglage d'une requête créée ici.
        unsafe { text.setPreferBackgroundProcessing(true) };
        text
    }

    fn lines_of(text: &VNRecognizeTextRequest) -> String {
        let lines: Vec<String> = text
            .results()
            .iter()
            .flatten()
            .filter_map(|line| line.topCandidates(1).firstObject())
            .filter(|candidate| candidate.confidence() >= 0.3)
            .map(|candidate| candidate.string().to_string())
            .collect();
        lines.join("\n").chars().take(MAX_TEXT_CHARS).collect()
    }

    fn perform(handler: &VNImageRequestHandler, requests: &[&VNRequest]) -> Result<(), String> {
        handler
            .performRequests_error(&NSArray::from_slice(requests))
            .map_err(|error| {
                let error = error.localizedDescription().to_string();
                if cfg!(debug_assertions) {
                    eprintln!("Vision a échoué : {error}");
                }
                error
            })
    }

    fn analyse_in_pool(image: &CGImage, read_text: bool) -> Result<Findings, String> {
        let (pixels, sharpness) = pixels_of(image).ok_or("image impossible à préparer")?;
        // SAFETY : requêtes créées, réglées et lues ici, sur le même fil ; les options sont vides ;
        // la classe de la note de beauté n'est utilisée que si ce macOS la connaît.
        unsafe {
            let labels = VNClassifyImageRequest::new();
            let print = VNGenerateImageFeaturePrintRequest::new();
            let faces = VNDetectFaceCaptureQualityRequest::new();
            let codes = VNDetectBarcodesRequest::new();
            let text = text_request(true);
            let beauty = has_beauty().then(|| VNCalculateImageAestheticsScoresRequest::new());

            let mut requests: Vec<&VNRequest> = vec![&labels, &print, &faces, &codes];
            if let Some(beauty) = &beauty {
                requests.push(beauty);
            }
            for request in &requests {
                request.setPreferBackgroundProcessing(true);
            }
            let handler = VNImageRequestHandler::initWithCVPixelBuffer_options(
                VNImageRequestHandler::alloc(),
                &pixels,
                &NSDictionary::new(),
            );
            let mut everything = requests.clone();
            everything.push(&text);
            let text = if !read_text || TEXT_READER_DOWN.load(Ordering::Relaxed) {
                perform(&handler, &requests)?;
                None
            } else if perform(&handler, &everything).is_ok() {
                note_text_reading(true);
                Some(lines_of(&text))
            } else {
                // Lecture du texte en échec : le reste est gardé, et le texte redemandé un peu plus
                // tard, plus simplement.
                perform(&handler, &requests)?;
                std::thread::sleep(RETRY_DELAY);
                let text = text_request(false);
                let read = perform(&handler, &[&text]).ok().map(|()| lines_of(&text));
                note_text_reading(read.is_some());
                read
            };

            let mut found = Findings::default();
            for label in labels.results().iter().flatten() {
                let trust = if label.hasMinimumRecall_forPrecision(0.01, 0.9) {
                    2
                } else {
                    u8::from(label.hasMinimumRecall_forPrecision(0.01, 0.7))
                };
                let confidence = label.confidence();
                if trust == 2 || confidence >= MIN_CONFIDENCE {
                    found.labels.push(Label {
                        name: label.identifier().to_string(),
                        confidence,
                        trust,
                    });
                }
            }
            found.labels.sort_by(|a, b| {
                (b.trust, b.confidence)
                    .partial_cmp(&(a.trust, a.confidence))
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            found.labels.truncate(MAX_LABELS);

            found.text = text;
            found.text_skipped = !read_text;

            for code in codes.results().iter().flatten() {
                if let Some(payload) = code.payloadStringValue() {
                    let payload = payload.to_string();
                    if !found.codes.contains(&payload) {
                        found.codes.push(payload);
                    }
                }
            }
            for face in faces.results().iter().flatten() {
                let area = face.boundingBox();
                found.faces.push(Face {
                    x: area.origin.x as f32,
                    // Vision compte depuis le bas.
                    y: (1.0 - area.origin.y - area.size.height) as f32,
                    width: area.size.width as f32,
                    height: area.size.height as f32,
                    quality: face
                        .faceCaptureQuality()
                        .map_or(0.0, |value| value.as_f32()),
                });
            }
            if let Some(score) = beauty
                .and_then(|request| request.results())
                .and_then(|results| results.firstObject())
            {
                found.beauty = Some(score.overallScore());
                found.utility = Some(score.isUtility());
            }
            if let Some(observation) = print.results().and_then(|results| results.firstObject()) {
                found.print = print_values(&observation);
            }
            found.sharpness = sharpness;
            Ok(found)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn un_vecteur_est_ramene_a_une_longueur_de_un() {
        let values = normalized(vec![3.0, 4.0]);
        assert!((values[0] - 0.6).abs() < 1e-6 && (values[1] - 0.8).abs() < 1e-6);
        assert!(normalized(vec![0.0; 4]).is_empty());
        assert!(normalized(vec![f32::NAN, 1.0]).is_empty());
    }

    /// Damier fin d'un côté, gris uni de l'autre : la partie nette compte.
    #[test]
    fn un_sujet_net_sur_fond_flou_reste_net() {
        let (width, height) = (160usize, 160usize);
        let image = |sharp_until: usize| -> Vec<u8> {
            (0..width * height)
                .map(|at| {
                    let (x, y) = (at % width, at / width);
                    if x < sharp_until && (x / 2 + y / 2) % 2 == 0 {
                        220
                    } else {
                        120
                    }
                })
                .collect()
        };
        let (sharp, portrait, flat) = (
            sharpness(&image(width), width, height),
            sharpness(&image(width / 4), width, height),
            sharpness(&image(0), width, height),
        );
        assert!(sharp > 50.0 && portrait > sharp * 0.8 && flat < 1.0);
        assert_eq!(sharpness(&[], 0, 0), 0.0);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn le_mot_d_essai_se_lit() {
        wait_for_text_reader();
        // Sans Vision (machine virtuelle), rien à vérifier.
        let Some(found) = mac::read_test_word() else {
            return;
        };
        if let Some(text) = found.text {
            assert_eq!(text, "HELLO");
        }
    }

    /// Seuils de flou (`BLUR_LIMITS`, src/lib/cleanup.ts) : netteté d'images floutées exprès, nommées
    /// « flou03__chat.jpg ». Même lancement que `mesures`.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "mesures sur un dossier d'images"]
    fn nettete_mesuree() {
        let Ok(folder) = std::env::var("METAMAP_ESSAIS") else {
            return;
        };
        let mut groups = std::collections::BTreeMap::<String, Vec<(f32, String)>>::new();
        for entry in std::fs::read_dir(folder).unwrap().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some((group, photo)) = name.split_once("__") else {
                continue;
            };
            let image = crate::thumbnails::decode(&entry.path(), ANALYSIS_SIZE).unwrap();
            let (_, sharpness) = mac::pixels_of(&image).unwrap();
            groups
                .entry(group.to_owned())
                .or_default()
                .push((sharpness, photo.to_owned()));
        }
        for (group, mut scores) in groups {
            scores.sort_by(|a, b| a.0.total_cmp(&b.0));
            let list: Vec<_> = scores
                .iter()
                .map(|(score, photo)| format!("{score:.1} {photo}"))
                .collect();
            println!("{group} : {}", list.join(" | "));
        }
    }

    /// Essais de réglage, à lancer à la main : METAMAP_ESSAIS=<dossier> cargo test … -- --ignored
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "mesures sur un dossier d'images"]
    fn mesures() {
        use std::time::Instant;
        let Ok(folder) = std::env::var("METAMAP_ESSAIS") else {
            return;
        };
        let mut files: Vec<_> = std::fs::read_dir(folder)
            .unwrap()
            .flatten()
            .map(|entry| entry.path())
            .collect();
        files.sort();
        let part = std::env::var("METAMAP_PARTIE").unwrap_or_default();
        let open = |path: &std::path::Path, size: u32| crate::thumbnails::decode(path, size);
        println!("version de Vision : {}", engine_version());
        if part == "memoire" {
            // Zones réservées aux images après chaque série : elles ne doivent pas s'accumuler.
            for (index, path) in files.iter().cycle().take(150).enumerate() {
                objc2::rc::autoreleasepool(|_| {
                    analyse(&open(path, ANALYSIS_SIZE).unwrap(), true).unwrap()
                });
                if index % 50 == 49 {
                    let map = std::process::Command::new("vmmap")
                        .args(["-summary", &std::process::id().to_string()])
                        .output()
                        .unwrap();
                    let map = String::from_utf8_lossy(&map.stdout).into_owned();
                    println!(
                        "{} photos : {}",
                        index + 1,
                        map.lines()
                            .find(|line| line.starts_with("IOSurface"))
                            .unwrap_or("aucune")
                    );
                }
            }
        } else if part == "vitesse" {
            let photos: Vec<_> = files
                .iter()
                .filter(|path| path.to_string_lossy().contains("photo"))
                .collect();
            for size in [1024, 1536, 2048] {
                let started = Instant::now();
                let images: Vec<_> = photos.iter().filter_map(|path| open(path, size)).collect();
                let opened = started.elapsed().as_secs_f64() * 1000.0 / photos.len() as f64;
                let _ = analyse(&images[0], true);
                let started = Instant::now();
                for image in &images {
                    analyse(image, true).unwrap();
                }
                println!(
                    "{size} px : ouvrir {opened:.0} ms, analyser {:.0} ms",
                    started.elapsed().as_secs_f64() * 1000.0 / images.len() as f64
                );
            }
            for workers in [1usize, 2, 3] {
                let started = Instant::now();
                std::thread::scope(|scope| {
                    for worker in 0..workers {
                        let photos = &photos;
                        scope.spawn(move || {
                            for path in photos.iter().skip(worker).step_by(workers) {
                                analyse(&open(path, ANALYSIS_SIZE).unwrap(), true).unwrap();
                            }
                        });
                    }
                });
                println!(
                    "{workers} à la fois, ouvrir et analyser en {ANALYSIS_SIZE} px : {:.0} ms par photo",
                    started.elapsed().as_secs_f64() * 1000.0 / photos.len() as f64
                );
            }
        } else if part == "texte" {
            for path in files
                .iter()
                .filter(|path| path.to_string_lossy().contains("texte"))
            {
                let found: Vec<String> = [1024, 1536, 2048, 4032]
                    .iter()
                    .map(|size| {
                        let text = analyse(&open(path, *size).unwrap(), true)
                            .unwrap()
                            .text
                            .unwrap_or_default();
                        format!(
                            "{size}:{}",
                            if text.contains("Marché ouverte") {
                                "lu"
                            } else {
                                "non"
                            }
                        )
                    })
                    .collect();
                println!(
                    "{} {}",
                    path.file_stem().unwrap().to_string_lossy(),
                    found.join(" ")
                );
            }
        } else {
            let found: Vec<_> = files
                .iter()
                .filter(|path| !path.to_string_lossy().contains("texte"))
                .map(|path| {
                    (
                        path.file_stem().unwrap().to_string_lossy().into_owned(),
                        analyse(&open(path, ANALYSIS_SIZE).unwrap(), true).unwrap(),
                    )
                })
                .collect();
            let near = |a: &Findings, b: &Findings| {
                a.print
                    .iter()
                    .zip(&b.print)
                    .map(|(x, y)| x * y)
                    .sum::<f32>()
            };
            for (name, one) in found.iter().filter(|(name, _)| name.starts_with("photo")) {
                let number = &name[5..7];
                let mut same = Vec::new();
                for (other, two) in found
                    .iter()
                    .filter(|(other, _)| &other[5..7] == number && other != name)
                {
                    same.push(format!("{}={:.3}", &other[..5], near(one, two)));
                }
                let best = found
                    .iter()
                    .filter(|(other, _)| &other[5..7] != number)
                    .map(|(_, two)| near(one, two))
                    .fold(f32::MIN, f32::max);
                println!(
                    "{name} beauté {:?} utilitaire {:?} netteté {:.1} | mêmes : {} | autre la plus proche : {best:.3} | {:?}",
                    one.beauty,
                    one.utility,
                    one.sharpness,
                    same.join(" "),
                    one.labels
                        .iter()
                        .take(6)
                        .map(|label| (label.name.as_str(), label.trust))
                        .collect::<Vec<_>>()
                );
            }
            println!("empreinte : {} valeurs", found[0].1.print.len());
        }
    }
}
