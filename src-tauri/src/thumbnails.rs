//! Vignettes des photos et des vidéos, fabriquées par macOS (ImageIO, AVFoundation) et gardées
//! sur le disque.
//!
//! L'interface les demande à l'adresse `thumb://localhost/<chemin encodé>?size=<pixels>`, où
//! `size` est le plus grand côté voulu. C'est bien plus rapide et économe que le décodage dans la
//! page. Les vignettes sont rangées dans ~/Library/Caches/<identifiant>/thumbnails.

use crate::analysis::{self, Analysis, Claim, Options, Outcome, Pace, Task};
use crate::files::AllowedRoots;
use crate::vision;
#[cfg(target_os = "macos")]
use objc2_core_foundation::CFRetained;
#[cfg(target_os = "macos")]
use objc2_core_graphics::CGImage;
use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::http::{Request, Response, StatusCode};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, UriSchemeContext, UriSchemeResponder};

/// À changer si le format des vignettes change, pour ne pas resservir les anciennes.
const CACHE_VERSION: u32 = 1;
const MIN_SIZE: u32 = 64;
const MAX_SIZE: u32 = 2048;
/// Taille au-delà de laquelle les vignettes les plus anciennes sont effacées au lancement.
const CACHE_LIMIT_BYTES: u64 = 1024 * 1024 * 1024;
const CACHE_TARGET_BYTES: u64 = 800 * 1024 * 1024;

pub fn cache_dir<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path()
        .app_cache_dir()
        .ok()
        .map(|dir| dir.join("thumbnails"))
}

struct Thumbnail {
    jpeg: Vec<u8>,
    width: usize,
    height: usize,
}

/// Extensions lues par AVFoundation (vidéos) ; tout le reste passe par ImageIO (photos).
const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "m4v", "mov", "3gp", "mts", "m2ts", "avi", "mkv", "webm",
];

fn is_video(path: &Path) -> bool {
    path.extension()
        .map(|extension| extension.to_string_lossy().to_lowercase())
        .is_some_and(|extension| VIDEO_EXTENSIONS.contains(&extension.as_str()))
}

#[cfg(target_os = "macos")]
fn render(path: &Path, max_pixel_size: u32) -> Option<Thumbnail> {
    encode_jpeg(&*decode(path, max_pixel_size)?, max_pixel_size)
}

#[cfg(not(target_os = "macos"))]
fn render(_path: &Path, _max_pixel_size: u32) -> Option<Thumbnail> {
    None
}

#[cfg(not(target_os = "macos"))]
fn decode(_path: &Path, _max_pixel_size: u32) -> Option<()> {
    None
}

#[cfg(not(target_os = "macos"))]
fn encode_jpeg(_image: &(), _max_pixel_size: u32) -> Option<Thumbnail> {
    None
}

/// Ouvre une photo, ou une image d'une vidéo, déjà réduite et tournée dans le bon sens.
#[cfg(target_os = "macos")]
pub(crate) fn decode(path: &Path, max_pixel_size: u32) -> Option<CFRetained<CGImage>> {
    if is_video(path) {
        decode_video(path, max_pixel_size)
    } else {
        decode_image(path, max_pixel_size)
    }
}

/// Encode une image en JPEG avec ImageIO, réduite à `max_pixel_size` si elle est plus grande.
#[cfg(target_os = "macos")]
fn encode_jpeg(image: &CGImage, max_pixel_size: u32) -> Option<Thumbnail> {
    use objc2_core_foundation::{CFDictionary, CFMutableData, CFNumber, CFString, CFType};
    use objc2_image_io::{
        CGImageDestination, CGImageSource, kCGImageDestinationImageMaxPixelSize,
        kCGImageDestinationLossyCompressionQuality,
    };

    let width = CGImage::width(Some(image));
    let height = CGImage::height(Some(image));
    let data = CFMutableData::new(None, 0)?;
    let jpeg_type = CFString::from_static_str("public.jpeg");
    // SAFETY : options absentes.
    let destination = unsafe { CGImageDestination::with_data(&data, &jpeg_type, 1, None) }?;
    let quality = CFNumber::new_f64(0.82);
    let largest = CFNumber::new_i32(max_pixel_size as i32);
    // SAFETY : constantes d'ImageIO, valeurs numériques attendues.
    let properties = unsafe {
        CFDictionary::<CFString, CFType>::from_slices(
            &[
                kCGImageDestinationLossyCompressionQuality,
                kCGImageDestinationImageMaxPixelSize,
            ],
            &[&quality, &largest],
        )
    };
    // SAFETY : image et dictionnaire valides.
    unsafe { destination.add_image(image, Some(properties.as_opaque())) };
    // SAFETY : destination valide, une image ajoutée.
    if !unsafe { destination.finalize() } {
        return None;
    }
    // Image réduite à l'enregistrement : ses dimensions se lisent dans le résultat.
    let (width, height) = if width.max(height) > max_pixel_size as usize {
        // SAFETY : données et options valides ; seul l'en-tête est lu.
        let saved = unsafe { CGImageSource::with_data(&data, None)?.image_at_index(0, None) }?;
        (CGImage::width(Some(&saved)), CGImage::height(Some(&saved)))
    } else {
        (width, height)
    };
    Some(Thumbnail {
        jpeg: data.to_vec(),
        width,
        height,
    })
}

/// Photos : ImageIO lit JPEG, HEIC, PNG, TIFF, RAW…, applique l'orientation EXIF et décode
/// directement en petite taille.
#[cfg(target_os = "macos")]
fn decode_image(path: &Path, max_pixel_size: u32) -> Option<CFRetained<CGImage>> {
    use objc2_core_foundation::{CFBoolean, CFDictionary, CFNumber, CFString, CFType, CFURL};
    use objc2_image_io::{
        CGImageSource, kCGImageSourceCreateThumbnailFromImageAlways,
        kCGImageSourceCreateThumbnailWithTransform, kCGImageSourceShouldCacheImmediately,
        kCGImageSourceThumbnailMaxPixelSize,
    };

    let url = CFURL::from_file_path(path)?;
    // SAFETY : options absentes.
    let source = unsafe { CGImageSource::with_url(&url, None) }?;

    let size = CFNumber::new_i32(max_pixel_size as i32);
    let yes: &CFType = CFBoolean::new(true);
    let no: &CFType = CFBoolean::new(false);
    // SAFETY : constantes fournies par ImageIO, valeurs du type attendu (booléens et nombre).
    let options = unsafe {
        CFDictionary::<CFString, CFType>::from_slices(
            &[
                kCGImageSourceCreateThumbnailFromImageAlways,
                kCGImageSourceCreateThumbnailWithTransform,
                kCGImageSourceThumbnailMaxPixelSize,
                kCGImageSourceShouldCacheImmediately,
            ],
            &[yes, yes, &size, no],
        )
    };
    // SAFETY : dictionnaire d'options construit ci-dessus avec les types attendus.
    unsafe { source.thumbnail_at_index(0, Some(options.as_opaque())) }
}

/// Vidéos : AVFoundation extrait une image vers le tiers de la vidéo (au plus à 1 s), rotation
/// appliquée. La fonction synchrone utilisée est dépréciée au profit d'une version asynchrone,
/// mais elle reste disponible et convient ici, puisqu'on est déjà hors du fil principal.
#[cfg(target_os = "macos")]
#[allow(deprecated)]
fn decode_video(path: &Path, max_pixel_size: u32) -> Option<CFRetained<CGImage>> {
    use objc2_av_foundation::{AVAsset, AVAssetImageGenerator};
    use objc2_core_foundation::CGSize;
    use objc2_core_media::CMTime;
    use objc2_foundation::{NSString, NSURL};

    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    // SAFETY : adresse de fichier valide ; les appels suivants portent sur des objets créés ici.
    unsafe {
        let asset = AVAsset::assetWithURL(&url);
        let duration = asset.duration().seconds();
        let seconds = if duration.is_finite() && duration > 0.0 {
            (duration / 3.0).min(1.0)
        } else {
            0.0
        };
        let generator = AVAssetImageGenerator::assetImageGeneratorWithAsset(&asset);
        generator.setAppliesPreferredTrackTransform(true);
        let size = f64::from(max_pixel_size);
        generator.setMaximumSize(CGSize {
            width: size,
            height: size,
        });
        generator
            .copyCGImageAtTime_actualTime_error(
                CMTime::with_seconds(seconds, 600),
                std::ptr::null_mut(),
            )
            .ok()
            .map(CFRetained::from)
    }
}

fn cache_key(path: &Path, metadata: &fs::Metadata, max_pixel_size: u32) -> String {
    let mut hasher = DefaultHasher::new();
    CACHE_VERSION.hash(&mut hasher);
    path.hash(&mut hasher);
    metadata.len().hash(&mut hasher);
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos())
        .hash(&mut hasher);
    max_pixel_size.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

/// Les dimensions sont rangées dans le nom du fichier : « <clé>_<largeur>x<hauteur>.jpg ».
fn find_cached(dir: &Path, key: &str) -> Option<(PathBuf, usize, usize)> {
    let prefix = format!("{key}_");
    let entry = fs::read_dir(dir)
        .ok()?
        .flatten()
        .find(|entry| entry.file_name().to_string_lossy().starts_with(&prefix))?;
    let name = entry.file_name().to_string_lossy().into_owned();
    let (width, height) = name
        .strip_prefix(&prefix)?
        .strip_suffix(".jpg")?
        .split_once('x')?;
    Some((entry.path(), width.parse().ok()?, height.parse().ok()?))
}

fn shard_dir(root: &Path, key: &str) -> PathBuf {
    root.join(&key[..2])
}

/// Range une vignette dans le cache ; rend le nombre d'octets écrits (0 en cas d'échec).
fn store(shard: &Path, key: &str, thumbnail: &Thumbnail) -> u64 {
    if fs::create_dir_all(shard).is_err() {
        return 0;
    }
    let target = shard.join(format!(
        "{key}_{}x{}.jpg",
        thumbnail.width, thumbnail.height
    ));
    let temporary = shard.join(format!("{key}.tmp{}", std::process::id()));
    if fs::write(&temporary, &thumbnail.jpeg).is_err() {
        return 0;
    }
    if fs::rename(&temporary, &target).is_err() {
        let _ = fs::remove_file(&temporary);
        return 0;
    }
    thumbnail.jpeg.len() as u64
}

/// `source` : « cache » (déjà sur le disque) ou « rendu » ; `elapsed` sert au journal de mesures.
fn ok_response(
    jpeg: Vec<u8>,
    width: usize,
    height: usize,
    source: &str,
    elapsed: Duration,
) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", "image/jpeg")
        .header("Cache-Control", "max-age=31536000, immutable")
        .header("Access-Control-Allow-Origin", "*")
        .header(
            "Access-Control-Expose-Headers",
            "X-Width, X-Height, X-Source, X-Elapsed-Ms",
        )
        .header("X-Width", width.to_string())
        .header("X-Height", height.to_string())
        .header("X-Source", source)
        .header(
            "X-Elapsed-Ms",
            format!("{:.1}", elapsed.as_secs_f64() * 1000.0),
        )
        .body(jpeg)
        .unwrap_or_default()
}

fn error_response(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Access-Control-Allow-Origin", "*")
        .body(Vec::new())
        .unwrap_or_default()
}

fn respond<R: Runtime>(app: &AppHandle<R>, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let started = Instant::now();
    let uri = request.uri();
    let encoded = uri.path().trim_start_matches('/');
    let Ok(path) = percent_encoding::percent_decode_str(encoded).decode_utf8() else {
        return error_response(StatusCode::BAD_REQUEST);
    };
    let size = uri
        .query()
        .and_then(|query| query.split('&').find_map(|pair| pair.strip_prefix("size=")))
        .and_then(|value| value.parse::<u32>().ok())
        .unwrap_or(600)
        .clamp(MIN_SIZE, MAX_SIZE);

    let Ok(path) = app.state::<AllowedRoots>().check(&path) else {
        return error_response(StatusCode::FORBIDDEN);
    };
    let Ok(metadata) = fs::metadata(&path) else {
        return error_response(StatusCode::NOT_FOUND);
    };

    let key = cache_key(&path, &metadata, size);
    let shard = cache_dir(app).map(|root| shard_dir(&root, &key));
    if let Some(shard) = &shard
        && let Some((cached, width, height)) = find_cached(shard, &key)
        && let Ok(jpeg) = fs::read(cached)
    {
        return ok_response(jpeg, width, height, "cache", started.elapsed());
    }

    let rendered = std::panic::catch_unwind(|| render(&path, size))
        .ok()
        .flatten();
    let Some(thumbnail) = rendered else {
        return error_response(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    };
    if let Some(shard) = shard {
        let written = store(&shard, &key, &thumbnail);
        app.state::<Preparation>()
            .cache_bytes
            .fetch_add(written, Ordering::Relaxed);
    }
    ok_response(
        thumbnail.jpeg,
        thumbnail.width,
        thumbnail.height,
        "rendu",
        started.elapsed(),
    )
}

/// Gestionnaire de l'adresse `thumb://` : le travail se fait hors du fil principal.
pub fn handle<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    ON_SCREEN.fetch_add(1, Ordering::SeqCst);
    mark_screen_activity();
    tauri::async_runtime::spawn_blocking(move || {
        let response = respond(&app, &request);
        mark_screen_activity();
        ON_SCREEN.fetch_sub(1, Ordering::SeqCst);
        responder.respond(response);
    });
}

// ---------------------------------------------------------------------------
// Préparation à l'avance : sur secteur, les vignettes de toute la bibliothèque sont fabriquées
// en arrière-plan, dans l'ordre de la galerie, pour que le défilement les trouve déjà prêtes.
// Elle cède la place aux vignettes demandées par l'écran, tourne en basse priorité (cœurs
// économes), s'arrête sur batterie ou en mode économie d'énergie, et avant que le cache ne
// dépasse la place prévue.
// ---------------------------------------------------------------------------

pub const PREPARATION_EVENT: &str = "thumbnails-preparation";
/// Vignettes demandées par l'écran en cours de fabrication.
static ON_SCREEN: AtomicUsize = AtomicUsize::new(0);
/// Dernière demande de l'écran (millisecondes depuis 1970).
static LAST_SCREEN_MS: AtomicU64 = AtomicU64::new(0);
/// La préparation reprend quand l'écran n'a rien demandé depuis ce délai (défilement arrêté).
const SCREEN_QUIET: Duration = Duration::from_millis(1000);
const POWER_CHECK: Duration = Duration::from_secs(20);
const STATUS_INTERVAL: Duration = Duration::from_millis(700);

#[derive(Default)]
pub struct Preparation {
    state: Mutex<PreparationState>,
    wake: Condvar,
    /// Place occupée par le cache, connue après le premier parcours ; mise à jour à chaque écriture.
    cache_bytes: AtomicU64,
}

struct Job {
    path: String,
    size: u32,
    /// La photo n'est pas dans l'analyse, ou a changé depuis.
    analyse: bool,
    /// Place dans la liste : la vue affichée d'abord.
    rank: usize,
}

/// Fichiers d'un disque externe, d'une carte ou d'un NAS. Un seul fil le lit, fichier après fichier,
/// pendant que les autres analysent ce qui est déjà lu ; et deux disques lents avancent ensemble.
#[derive(Default)]
struct SlowDisk {
    volume: String,
    waiting: VecDeque<Job>,
    reading: bool,
    /// Lus d'avance, prêts à être ouverts sans attendre le disque.
    ready: VecDeque<ReadyJob>,
    ready_bytes: u64,
}

struct ReadyJob {
    job: Job,
    path: PathBuf,
    work: Work,
    bytes: u64,
}

/// Lecture d'avance, par disque : au plus ce nombre de fichiers et d'octets.
const AHEAD_FILES: usize = 8;
const AHEAD_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Default)]
struct PreparationState {
    /// Fichiers du disque du Mac, assez rapide pour être lu au moment voulu.
    queue: VecDeque<Job>,
    slow: Vec<SlowDisk>,
    /// Photos à traiter en même temps, selon le rythme choisi.
    limit: usize,
    /// Fils au travail, quelle que soit la liste.
    busy: usize,
    pace: Pace,
    on_battery: bool,
    /// Photos que l'analyse doit voir : la bibliothèque, moins ce que les Réglages écartent.
    to_analyse: usize,
    /// Fichier commencé en dernier.
    current: Option<String>,
    /// Disques lents qui ont déjà leur fil de lecture.
    readers: HashSet<String>,
    /// Change à chaque nouvelle liste : un travail fini en retard ne compte pas dans la suivante.
    pass: u64,
    total: usize,
    done: usize,
    analysed: usize,
    /// Travaux en cours de cette liste.
    active: usize,
    /// Toute la bibliothèque, pour oublier à la fin les photos qui n'existent plus.
    listed: HashSet<String>,
    /// « Analyser maintenant » : avance même sur batterie, jusqu'à la fin de la liste.
    forced: bool,
    cache_full: bool,
    power: Option<&'static str>,
    workers: usize,
    cache_measured: bool,
    last_status: Option<Instant>,
}

/// État envoyé à l'interface (Réglages).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparationStatus {
    done: usize,
    total: usize,
    /// « batterie », « économie d'énergie » ou « cache plein ».
    paused: Option<&'static str>,
    analysis: AnalysisStatus,
}

/// Où en est l'analyse des photos (analysis.rs).
#[derive(Clone, Serialize)]
pub struct AnalysisStatus {
    done: usize,
    total: usize,
    /// « arrêtée », « batterie », « économie d'énergie », « enregistrement impossible » ou
    /// « indisponible » (Vision ne marche pas).
    paused: Option<&'static str>,
    /// Il reste des photos à voir dans la liste.
    running: bool,
    /// Fichiers écartés par les Réglages (vidéos, dossiers).
    skipped: usize,
    /// Nom du fichier commencé en dernier.
    current: Option<String>,
    /// Photos traitées en ce moment, et fichiers des disques lents lus d'avance.
    workers: usize,
    ahead: usize,
}

impl PreparationState {
    /// Reste-t-il quelque chose à lire ou à traiter ?
    fn has_work(&self) -> bool {
        !self.queue.is_empty()
            || self
                .slow
                .iter()
                .any(|disk| disk.reading || !disk.waiting.is_empty() || !disk.ready.is_empty())
    }

    /// Plus de place prévue pour les vignettes : elles se feront à l'affichage. Seules restent les
    /// photos à analyser.
    fn drop_thumbnails_only(&mut self, analysing: bool) {
        let needed = |job: &Job| analysing && job.analyse;
        for queue in std::iter::once(&mut self.queue)
            .chain(self.slow.iter_mut().map(|disk| &mut disk.waiting))
        {
            while queue.front().is_some_and(|job| !needed(job)) {
                queue.pop_front();
            }
        }
    }

    /// Prochain fichier à traiter, dans l'ordre de la liste, parmi ceux qui ne font pas attendre un
    /// disque lent.
    fn next(&mut self) -> Option<Picked> {
        let ahead = self
            .slow
            .iter()
            .enumerate()
            .filter_map(|(index, disk)| Some((disk.ready.front()?.job.rank, index)))
            .min();
        match (ahead, self.queue.front()) {
            (Some((rank, index)), front) if front.is_none_or(|job| rank < job.rank) => {
                let disk = &mut self.slow[index];
                let ready = disk.ready.pop_front()?;
                disk.ready_bytes -= ready.bytes;
                Some(Picked::Ready(ready))
            }
            _ => self.queue.pop_front().map(Picked::Direct),
        }
    }

    /// Prochain fichier à lire d'avance sur ce disque.
    fn next_to_read(&mut self, volume: &str) -> Option<Job> {
        if self.power.is_some() {
            return None;
        }
        let disk = self.slow.iter_mut().find(|disk| disk.volume == volume)?;
        if disk.ready.len() >= AHEAD_FILES || disk.ready_bytes >= AHEAD_BYTES {
            return None;
        }
        let job = disk.waiting.pop_front()?;
        disk.reading = true;
        Some(job)
    }

    /// Un fichier de plus est fini.
    fn count(&mut self, job: &Job, outcome: Outcome, thumbnail: bool) {
        if thumbnail {
            self.done = (self.done + 1).min(self.total);
        }
        if job.analyse && outcome == Outcome::Done {
            self.analysed = (self.analysed + 1).min(self.to_analyse);
        }
    }
}

enum Picked {
    Direct(Job),
    Ready(ReadyJob),
}

impl Picked {
    fn job(&self) -> &Job {
        match self {
            Picked::Direct(job) => job,
            Picked::Ready(ready) => &ready.job,
        }
    }
}

/// Disque externe ou réseau qui contient ce fichier ; rien pour le disque du Mac.
fn slow_volume(path: &str) -> Option<&str> {
    let name = path.strip_prefix("/Volumes/")?.split('/').next()?;
    (!name.is_empty()).then(|| &path[..name.len() + "/Volumes/".len()])
}

impl Preparation {
    fn lock(&self) -> MutexGuard<'_, PreparationState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

fn status_of(state: &PreparationState, analysis: &Analysis) -> PreparationStatus {
    PreparationStatus {
        done: state.done,
        total: state.total,
        paused: if state.cache_full {
            Some("cache plein")
        } else {
            state.power
        },
        analysis: AnalysisStatus {
            done: state.analysed,
            total: state.to_analyse,
            paused: analysis.stopped().or(state.power),
            running: state.active > 0 || state.has_work(),
            skipped: state.total.saturating_sub(state.to_analyse),
            current: state.current.clone(),
            workers: state.busy,
            ahead: state.slow.iter().map(|disk| disk.ready.len()).sum(),
        },
    }
}

fn emit_status<R: Runtime>(app: &AppHandle<R>, state: &mut PreparationState, force: bool) {
    let due = state
        .last_status
        .is_none_or(|last| last.elapsed() >= STATUS_INTERVAL);
    if force || due {
        state.last_status = Some(Instant::now());
        let _ = app.emit(
            PREPARATION_EVENT,
            status_of(state, &app.state::<Analysis>()),
        );
    }
}

/// L'analyse vient d'être arrêtée ou effacée : l'interface doit le savoir.
pub fn analysis_changed<R: Runtime>(app: &AppHandle<R>) {
    let preparation = app.state::<Preparation>();
    let mut state = preparation.lock();
    state.forced = false;
    if analysis::store_file(app).is_some_and(|file| !file.exists()) {
        state.analysed = 0;
    }
    emit_status(app, &mut state, true);
    preparation.wake.notify_all();
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn mark_screen_activity() {
    LAST_SCREEN_MS.store(now_ms(), Ordering::Relaxed);
}

/// Attend que l'écran soit servi et calme : la préparation n'utilise que le temps libre.
fn wait_for_quiet_screen() {
    loop {
        let quiet_for = now_ms().saturating_sub(LAST_SCREEN_MS.load(Ordering::Relaxed));
        if ON_SCREEN.load(Ordering::SeqCst) == 0 && quiet_for >= SCREEN_QUIET.as_millis() as u64 {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Fichier d'iCloud ou de Google Drive dont le contenu n'est pas sur ce Mac : l'ouvrir le ferait
/// télécharger, et toute la bibliothèque avec lui.
#[cfg(target_os = "macos")]
fn only_online(metadata: &fs::Metadata) -> bool {
    use std::os::macos::fs::MetadataExt;
    const SF_DATALESS: u32 = 0x4000_0000;
    metadata.st_flags() & SF_DATALESS != 0
}

#[cfg(not(target_os = "macos"))]
fn only_online(_metadata: &fs::Metadata) -> bool {
    false
}

/// Ce qu'il y a à faire pour un fichier.
enum Look {
    /// Rien : vignette déjà là, analyse déjà faite ou impossible.
    Settled(Outcome),
    Work(Work),
}

struct Work {
    key: String,
    shard: PathBuf,
    thumbnail_missing: bool,
    analysis: Result<Task, Outcome>,
}

/// Première étape : regarde ce qui manque, en lisant le moins possible.
fn look(root: &Path, path: &Path, job: &Job, thumbnail_wanted: bool, analysis: &Analysis) -> Look {
    let Ok(metadata) = fs::metadata(path) else {
        return Look::Settled(Outcome::Later);
    };
    if only_online(&metadata) {
        return Look::Settled(Outcome::Later);
    }
    let key = cache_key(path, &metadata, job.size);
    let shard = shard_dir(root, &key);
    let thumbnail_missing = thumbnail_wanted && find_cached(&shard, &key).is_none();
    let claim = if job.analyse {
        analysis.claim(&job.path, path, &metadata)
    } else {
        Claim::Settled(Outcome::Done)
    };
    let analysis = match claim {
        Claim::Todo(task) => Ok(task),
        Claim::Settled(outcome) if thumbnail_missing => Err(outcome),
        Claim::Settled(outcome) => return Look::Settled(outcome),
    };
    Look::Work(Work {
        key,
        shard,
        thumbnail_missing,
        analysis,
    })
}

/// Seconde étape : le fichier n'est ouvert qu'une fois pour sa vignette et son analyse. Rend les
/// octets écrits dans le cache, et l'issue de l'analyse.
fn carry_out(path: &Path, job: &Job, work: Work, analysis: &Analysis) -> (u64, Outcome) {
    let task = work.analysis.and_then(|task| {
        if analysis.stopped().is_none() && analysis.reads_text() {
            vision::wait_for_text_reader();
        }
        analysis.start(&task).map_or(Ok(task), Err)
    });
    if task.is_err() && !work.thumbnail_missing {
        return (0, task.err().unwrap_or(Outcome::Later));
    }
    let size = match &task {
        Ok(_) => job.size.max(vision::ANALYSIS_SIZE),
        Err(_) => job.size,
    };
    let image = std::panic::catch_unwind(|| decode(path, size))
        .ok()
        .flatten();
    let mut written = 0;
    if work.thumbnail_missing
        && let Some(image) = &image
        && let Some(thumbnail) = encode_jpeg(image, job.size)
    {
        written = store(&work.shard, &work.key, &thumbnail);
    }
    let outcome = match task {
        Err(outcome) => outcome,
        Ok(task) => {
            let found = image
                .as_ref()
                .map(|image| vision::analyse(image, analysis.reads_text()));
            analysis.finish(&task, path, found)
        }
    };
    (written, outcome)
}

/// Les deux étapes à la suite, pour un fichier du disque du Mac.
fn prepare_one(
    root: &Path,
    path: &Path,
    job: &Job,
    thumbnail_wanted: bool,
    analysis: &Analysis,
) -> (u64, Outcome) {
    match look(root, path, job, thumbnail_wanted, analysis) {
        Look::Settled(outcome) => (0, outcome),
        Look::Work(work) => carry_out(path, job, work, analysis),
    }
}

/// Lit un fichier d'avance : macOS le garde en mémoire, et l'ouvrir ensuite n'attend plus le disque.
/// Rend le nombre d'octets lus.
fn read_ahead(path: &Path) -> std::io::Result<u64> {
    use std::io::{Read, Seek, SeekFrom};
    const BLOCK: u64 = 1024 * 1024;
    const WHOLE: u64 = 64 * BLOCK;
    let mut file = fs::File::open(path)?;
    let size = file.metadata()?.len();
    let mut buffer = vec![0u8; BLOCK as usize];
    // Vidéos et très gros fichiers : le début suffit, avec la fin, où se trouve souvent le sommaire.
    let head = if is_video(path) {
        4 * BLOCK
    } else if size > WHOLE {
        8 * BLOCK
    } else {
        size
    };
    let mut read = 0;
    while read < head.min(size) {
        match file.read(&mut buffer)? {
            0 => break,
            count => read += count as u64,
        }
    }
    if size > read {
        file.seek(SeekFrom::Start(size.saturating_sub(BLOCK).max(read)))?;
        while let count @ 1.. = file.read(&mut buffer)? {
            read += count as u64;
        }
    }
    Ok(read)
}

/// Pourquoi la préparation doit attendre : Mac sur batterie, ou en mode économie d'énergie.
/// `battery_allowed` : l'utilisateur accepte de continuer sur batterie.
fn power_pause(battery_allowed: bool) -> Option<&'static str> {
    if power::low_power_mode() {
        Some("économie d'énergie")
    } else if !battery_allowed && power::on_battery() {
        Some("batterie")
    } else {
        None
    }
}

/// Fil de lecture d'un disque lent : regarde ce qui manque et lit les fichiers d'avance.
fn read_loop<R: Runtime>(app: AppHandle<R>, volume: String) {
    let Some(root) = cache_dir(&app) else { return };
    set_priority(Pace::Normal);
    let preparation = app.state::<Preparation>();
    let analysis = app.state::<Analysis>();
    loop {
        let (job, pass, thumbnail_wanted) = {
            let mut state = preparation.lock();
            loop {
                if let Some(job) = state.next_to_read(&volume) {
                    break (job, state.pass, !state.cache_full);
                }
                state = preparation
                    .wake
                    .wait(state)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
            }
        };
        let _awake = power::StayActive::new();
        wait_for_quiet_screen();
        let seen = app
            .state::<AllowedRoots>()
            .check(&job.path)
            .ok()
            .map(|path| {
                let look = look(&root, &path, &job, thumbnail_wanted, &analysis);
                // Fichier illisible : la seconde étape s'en apercevra.
                let bytes = match &look {
                    Look::Work(_) => read_ahead(&path).unwrap_or(0),
                    Look::Settled(_) => 0,
                };
                (path, look, bytes)
            });
        let mut state = preparation.lock();
        if state.pass != pass {
            continue;
        }
        let ready = match seen {
            Some((path, Look::Work(work), bytes)) => Some((path, work, bytes)),
            Some((_, Look::Settled(outcome), _)) => {
                state.count(&job, outcome, thumbnail_wanted);
                None
            }
            None => {
                state.count(&job, Outcome::Later, thumbnail_wanted);
                None
            }
        };
        if let Some(disk) = state.slow.iter_mut().find(|disk| disk.volume == volume) {
            disk.reading = false;
            if let Some((path, work, bytes)) = ready {
                disk.ready_bytes += bytes;
                disk.ready.push_back(ReadyJob {
                    job,
                    path,
                    work,
                    bytes,
                });
            }
        }
        emit_status(&app, &mut state, false);
        preparation.wake.notify_all();
    }
}

fn prepare_loop<R: Runtime>(app: AppHandle<R>) {
    let Some(root) = cache_dir(&app) else { return };
    let preparation = app.state::<Preparation>();
    {
        let mut state = preparation.lock();
        if !state.cache_measured {
            state.cache_measured = true;
            drop(state);
            let bytes = cached_files(&root).iter().map(|(_, size, _)| size).sum();
            preparation.cache_bytes.store(bytes, Ordering::Relaxed);
        }
    }
    let analysis = app.state::<Analysis>();
    let mut awake = None;
    let mut priority = None;
    loop {
        // Attend du travail, puis le secteur.
        let (picked, pass, pace, thumbnail_wanted) = {
            let mut state = preparation.lock();
            loop {
                let cache_full =
                    preparation.cache_bytes.load(Ordering::Relaxed) >= CACHE_TARGET_BYTES;
                if cache_full {
                    state.drop_thumbnails_only(analysis.stopped().is_none());
                }
                if !state.has_work() {
                    if state.cache_full != cache_full {
                        state.cache_full = cache_full;
                        emit_status(&app, &mut state, true);
                    }
                    if state.active == 0 && !state.listed.is_empty() {
                        state = finish_pass(&app, &preparation, state);
                        continue;
                    }
                    awake = None;
                    state = preparation
                        .wake
                        .wait(state)
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    continue;
                }
                let power = if state.forced {
                    None
                } else {
                    power_pause(state.on_battery)
                };
                if state.power != power || state.cache_full != cache_full {
                    state.power = power;
                    state.cache_full = cache_full;
                    emit_status(&app, &mut state, true);
                    // Les fils de lecture suivent la même pause.
                    preparation.wake.notify_all();
                }
                if power.is_none() && state.busy < state.limit {
                    if let Some(picked) = state.next() {
                        state.active += 1;
                        state.busy += 1;
                        state.current = picked.job().path.rsplit('/').next().map(str::to_owned);
                        // Une place s'est libérée dans la lecture d'avance.
                        preparation.wake.notify_all();
                        break (picked, state.pass, state.pace, !cache_full);
                    }
                } else {
                    awake = None;
                }
                // Batterie, assez de fils au travail, ou disque lent encore en train de lire.
                state = preparation
                    .wake
                    .wait_timeout(state, POWER_CHECK)
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .0;
            }
        };
        if awake.is_none() {
            awake = Some(power::StayActive::new());
        }
        if priority != Some(pace) {
            priority = Some(pace);
            set_priority(pace);
        }
        // Les vignettes demandées par l'écran passent d'abord.
        wait_for_quiet_screen();
        let (job, (written, outcome)) = match picked {
            // Vérifié ici plutôt qu'à la réception de la liste, pour ne pas bloquer l'interface.
            Picked::Direct(job) => {
                let result = match app.state::<AllowedRoots>().check(&job.path) {
                    Ok(path) => {
                        in_pool(|| prepare_one(&root, &path, &job, thumbnail_wanted, &analysis))
                    }
                    Err(_) => (0, Outcome::Later),
                };
                (job, result)
            }
            Picked::Ready(ReadyJob {
                job, path, work, ..
            }) => {
                let result = in_pool(|| carry_out(&path, &job, work, &analysis));
                (job, result)
            }
        };
        preparation
            .cache_bytes
            .fetch_add(written, Ordering::Relaxed);
        let mut state = preparation.lock();
        state.busy -= 1;
        // Une nouvelle liste est arrivée entre-temps : elle a remis les compteurs à zéro.
        if state.pass != pass {
            preparation.wake.notify_all();
            continue;
        }
        state.active -= 1;
        state.count(&job, outcome, thumbnail_wanted);
        let finished = state.active == 0 && !state.has_work();
        if finished {
            state.current = None;
        }
        emit_status(&app, &mut state, finished);
        // Un autre fil attendait peut-être la fin de la liste, ou une place.
        preparation.wake.notify_all();
    }
}

/// Toute la liste a été vue : l'analyse oublie les photos qui n'existent plus sur le disque.
fn finish_pass<'a, R: Runtime>(
    app: &AppHandle<R>,
    preparation: &'a Preparation,
    mut state: MutexGuard<'a, PreparationState>,
) -> MutexGuard<'a, PreparationState> {
    let listed = std::mem::take(&mut state.listed);
    state.forced = false;
    drop(state);
    app.state::<Analysis>()
        .forget_missing(&listed, &app.state::<AllowedRoots>().paths());
    let mut state = preparation.lock();
    emit_status(app, &mut state, true);
    state
}

/// Libère au fur et à mesure les objets temporaires de macOS : ces fils ne s'arrêtent jamais.
#[cfg(target_os = "macos")]
fn in_pool<T>(work: impl FnOnce() -> T) -> T {
    objc2::rc::autoreleasepool(|_| work())
}

#[cfg(not(target_os = "macos"))]
fn in_pool<T>(work: impl FnOnce() -> T) -> T {
    work()
}

/// Fils de préparation : basse priorité, sur les cœurs économes quand il y en a, sauf si
/// l'utilisateur a demandé d'aller vite.
#[cfg(target_os = "macos")]
fn set_priority(pace: Pace) {
    const QOS_CLASS_DEFAULT: u32 = 0x15;
    const QOS_CLASS_UTILITY: u32 = 0x11;
    const QOS_CLASS_BACKGROUND: u32 = 0x09;
    let class = match pace {
        Pace::Discreet => QOS_CLASS_BACKGROUND,
        Pace::Normal => QOS_CLASS_UTILITY,
        Pace::Fast => QOS_CLASS_DEFAULT,
    };
    unsafe extern "C" {
        fn pthread_set_qos_class_self_np(qos_class: u32, relative_priority: i32) -> i32;
    }
    // SAFETY : change seulement la priorité du fil courant.
    unsafe {
        pthread_set_qos_class_self_np(class, 0);
    }
}

#[cfg(not(target_os = "macos"))]
fn set_priority(_pace: Pace) {}

/// Photos traitées à la fois. macOS partage de toute façon une grande part du travail entre elles.
fn workers_for(pace: Pace, cores: usize) -> usize {
    match pace {
        Pace::Discreet => 1,
        Pace::Normal => (cores / 4).clamp(1, 3),
        Pace::Fast => (cores / 2).clamp(2, 6),
    }
}

#[cfg(target_os = "macos")]
mod power {
    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_core_foundation::{CFRetained, CFString, CFType};
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};
    use std::ptr::NonNull;

    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOPSCopyPowerSourcesInfo() -> *mut CFType;
        fn IOPSGetProvidingPowerSourceType(snapshot: *const CFType) -> *const CFString;
    }

    /// Source d'alimentation actuelle : « AC Power », « Battery Power » ou « UPS Power ».
    pub fn on_battery() -> bool {
        // SAFETY : l'instantané est rendu retenu (on le libère à la fin) ; la chaîne lui appartient
        // et n'est lue que pendant qu'il existe.
        unsafe {
            let Some(snapshot) = NonNull::new(IOPSCopyPowerSourcesInfo()) else {
                return false;
            };
            let snapshot = CFRetained::from_raw(snapshot);
            IOPSGetProvidingPowerSourceType(&*snapshot)
                .as_ref()
                .is_some_and(|kind| kind.to_string() == "Battery Power")
        }
    }

    pub fn low_power_mode() -> bool {
        NSProcessInfo::processInfo().isLowPowerModeEnabled()
    }

    /// Tant qu'il existe, macOS ne ralentit pas l'application quand sa fenêtre est cachée. Le Mac
    /// peut toujours se mettre en veille.
    pub struct StayActive(Retained<ProtocolObject<dyn NSObjectProtocol>>);

    impl StayActive {
        pub fn new() -> Self {
            Self(
                NSProcessInfo::processInfo().beginActivityWithOptions_reason(
                    NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
                    &NSString::from_str("Analyse des photos"),
                ),
            )
        }
    }

    impl Drop for StayActive {
        fn drop(&mut self) {
            // SAFETY : jeton rendu par beginActivityWithOptions, rendu une seule fois.
            unsafe { NSProcessInfo::processInfo().endActivity(&self.0) };
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod power {
    pub fn on_battery() -> bool {
        false
    }
    pub fn low_power_mode() -> bool {
        false
    }
    pub struct StayActive;
    impl StayActive {
        pub fn new() -> Self {
            Self
        }
    }
}

/// Fichier de la bibliothèque : chemin, taille de vignette, puis poids (octets) et date de
/// modification (ms) relevés au dernier parcours du dossier ; enfin, faux si les Réglages écartent
/// ce fichier de l'analyse.
type Listed = (String, u32, f64, f64, bool);

/// Remplace la liste à préparer, dans l'ordre de la galerie. `options` : réglages de l'analyse.
#[tauri::command]
pub async fn prepare_thumbnails(
    app: AppHandle,
    items: Vec<Listed>,
    options: Options,
) -> Result<PreparationStatus, String> {
    static LISTS: AtomicU64 = AtomicU64::new(0);
    let pass = LISTS.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || start_pass(&app, items, options, pass))
        .await
        .map_err(|error| error.to_string())
}

fn start_pass(
    app: &AppHandle,
    items: Vec<Listed>,
    options: Options,
    pass: u64,
) -> PreparationStatus {
    let preparation = app.state::<Preparation>();
    let analysis = app.state::<Analysis>();
    analysis.enable(options.enabled);
    analysis.want_text(options.text);
    // Aucun fichier n'est touché ici : la comparaison se fait avec ce que le parcours a relevé.
    let known = analysis::store_file(app)
        .filter(|file| options.enabled || file.exists())
        .map(|file| analysis.known(&file))
        .unwrap_or_default();
    let total = items.len();
    let mut listed = HashSet::with_capacity(total);
    let mut queue = VecDeque::new();
    let mut slow: Vec<SlowDisk> = Vec::new();
    let (mut to_analyse, mut analysed) = (0, 0);
    for (rank, (path, size, bytes, modified, wanted)) in items.into_iter().enumerate() {
        let seen = known
            .get(&path)
            .is_some_and(|state| state.size == bytes as i64 && state.modified == modified as i64);
        to_analyse += usize::from(wanted);
        analysed += usize::from(wanted && seen);
        listed.insert(path.clone());
        let volume = slow_volume(&path).map(str::to_owned);
        let job = Job {
            path,
            size: size.clamp(MIN_SIZE, MAX_SIZE),
            analyse: wanted && !seen,
            rank,
        };
        match volume {
            None => queue.push_back(job),
            Some(volume) => match slow.iter_mut().find(|disk| disk.volume == volume) {
                Some(disk) => disk.waiting.push_back(job),
                None => slow.push(SlowDisk {
                    volume,
                    waiting: VecDeque::from([job]),
                    ..SlowDisk::default()
                }),
            },
        }
    }
    let mut state = preparation.lock();
    if pass < state.pass {
        // Une liste plus récente est déjà en place.
        return status_of(&state, &analysis);
    }
    state.pass = pass;
    state.total = total;
    state.done = 0;
    state.active = 0;
    state.to_analyse = to_analyse;
    state.analysed = analysed;
    state.listed = listed;
    state.queue = queue;
    state.slow = slow;
    state.cache_full = false;
    state.current = None;
    state.pace = options.pace;
    state.on_battery = options.on_battery;
    let cores = std::thread::available_parallelism().map_or(1, |count| count.get());
    state.limit = workers_for(options.pace, cores);
    while state.workers < state.limit {
        state.workers += 1;
        let app = app.clone();
        let _ = std::thread::Builder::new()
            .name("preparation".into())
            .spawn(move || prepare_loop(app));
    }
    let volumes: Vec<String> = state.slow.iter().map(|disk| disk.volume.clone()).collect();
    for volume in volumes {
        if state.readers.insert(volume.clone()) {
            let app = app.clone();
            let _ = std::thread::Builder::new()
                .name("lecture d'avance".into())
                .spawn(move || read_loop(app, volume));
        }
    }
    preparation.wake.notify_all();
    status_of(&state, &analysis)
}

/// « Analyser maintenant » : sans attendre le secteur, jusqu'à la fin de la liste.
#[tauri::command]
pub async fn analyse_now(
    app: AppHandle,
    preparation: State<'_, Preparation>,
) -> Result<(), String> {
    let mut state = preparation.lock();
    // Rien à faire si la liste est déjà finie.
    state.forced = !state.listed.is_empty();
    state.power = None;
    emit_status(&app, &mut state, true);
    preparation.wake.notify_all();
    Ok(())
}

// ---------------------------------------------------------------------------
// Gestion du cache
// ---------------------------------------------------------------------------

fn cached_files(root: &Path) -> Vec<(PathBuf, u64, std::time::SystemTime)> {
    let mut out = Vec::new();
    let Ok(shards) = fs::read_dir(root) else {
        return out;
    };
    for shard in shards.flatten() {
        let Ok(entries) = fs::read_dir(shard.path()) else {
            continue;
        };
        for entry in entries.flatten() {
            if let Ok(metadata) = entry.metadata()
                && metadata.is_file()
            {
                let used = metadata
                    .accessed()
                    .or_else(|_| metadata.modified())
                    .unwrap_or(UNIX_EPOCH);
                out.push((entry.path(), metadata.len(), used));
            }
        }
    }
    out
}

/// Efface les vignettes les moins récemment utilisées si le cache dépasse la limite.
pub fn prune_cache<R: Runtime>(app: &AppHandle<R>) {
    let Some(root) = cache_dir(app) else { return };
    let mut files = cached_files(&root);
    let mut total: u64 = files.iter().map(|(_, size, _)| size).sum();
    if total <= CACHE_LIMIT_BYTES {
        return;
    }
    files.sort_by_key(|(_, _, used)| *used);
    for (path, size, _) in files {
        if total <= CACHE_TARGET_BYTES {
            break;
        }
        if fs::remove_file(path).is_ok() {
            total -= size;
        }
    }
}

#[tauri::command]
pub async fn thumbnail_cache_size(app: AppHandle) -> Result<u64, String> {
    let Some(root) = cache_dir(&app) else {
        return Ok(0);
    };
    tauri::async_runtime::spawn_blocking(move || {
        cached_files(&root).iter().map(|(_, size, _)| size).sum()
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn clear_thumbnail_cache(app: AppHandle) -> Result<(), String> {
    let Some(root) = cache_dir(&app) else {
        return Ok(());
    };
    app.state::<Preparation>()
        .cache_bytes
        .store(0, Ordering::Relaxed);
    match fs::remove_dir_all(&root) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    struct Bench(PathBuf);

    impl Bench {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("metamap-vignettes-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        /// Image BMP écrite à la main : dégradé et rayures, lisible par macOS sans autre outil.
        fn picture(&self, name: &str, width: u32, height: u32) -> PathBuf {
            let row = (width as usize * 3).div_ceil(4) * 4;
            let mut bytes = Vec::with_capacity(54 + row * height as usize);
            bytes.extend(b"BM");
            bytes.extend((54 + row as u32 * height).to_le_bytes());
            bytes.extend([0u8; 4]);
            bytes.extend(54u32.to_le_bytes());
            bytes.extend(40u32.to_le_bytes());
            bytes.extend(width.to_le_bytes());
            bytes.extend(height.to_le_bytes());
            bytes.extend([1, 0, 24, 0]);
            bytes.extend([0u8; 24]);
            for y in 0..height {
                let start = bytes.len();
                for x in 0..width {
                    let stripe = if (x / 40) % 2 == 0 { 40 } else { 200 };
                    bytes.extend([(x * 255 / width) as u8, (y * 255 / height) as u8, stripe]);
                }
                bytes.resize(start + row, 0);
            }
            let path = self.0.join(name);
            fs::write(&path, bytes).unwrap();
            path
        }
    }

    impl Drop for Bench {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn job(path: &Path, size: u32) -> Job {
        Job {
            path: path.to_string_lossy().into_owned(),
            size,
            analyse: true,
            rank: 0,
        }
    }

    fn listed(path: &str, rank: usize) -> Job {
        Job {
            rank,
            ..job(Path::new(path), 600)
        }
    }

    fn ready(path: &str, rank: usize, bytes: u64) -> ReadyJob {
        ReadyJob {
            job: listed(path, rank),
            path: path.into(),
            work: Work {
                key: String::new(),
                shard: PathBuf::new(),
                thumbnail_missing: false,
                analysis: Err(Outcome::Done),
            },
            bytes,
        }
    }

    #[test]
    fn un_disque_lent_est_lu_d_avance_sans_faire_attendre_les_autres() {
        assert_eq!(
            slow_volume("/Volumes/NAS/Photos/a.jpg"),
            Some("/Volumes/NAS")
        );
        assert_eq!(slow_volume("/Users/lea/a.jpg"), None);
        assert_eq!(slow_volume("/Volumes/"), None);

        let disk = |volume: &str, ranks: std::ops::Range<usize>| SlowDisk {
            volume: volume.into(),
            waiting: ranks
                .map(|rank| listed(&format!("{volume}/{rank}.jpg"), rank))
                .collect(),
            ..SlowDisk::default()
        };
        let mut state = PreparationState {
            queue: VecDeque::from([listed("/Users/lea/50.jpg", 50)]),
            slow: vec![disk("/Volumes/NAS", 0..30), disk("/Volumes/Disque", 30..40)],
            ..PreparationState::default()
        };
        // Rien n'est encore lu sur les disques lents : le disque du Mac avance.
        assert_eq!(state.next().unwrap().job().rank, 50);
        assert!(state.next().is_none() && state.has_work());

        // Chaque disque est lu de son côté, et s'arrête à la limite de fichiers ou d'octets.
        for rank in 0..AHEAD_FILES {
            assert_eq!(state.next_to_read("/Volumes/NAS").unwrap().rank, rank);
            state.slow[0]
                .ready
                .push_back(ready("/Volumes/NAS/x.jpg", rank, 10));
            state.slow[0].ready_bytes += 10;
        }
        assert!(state.next_to_read("/Volumes/NAS").is_none());
        assert_eq!(state.next_to_read("/Volumes/Disque").unwrap().rank, 30);
        state.slow[1]
            .ready
            .push_back(ready("/Volumes/Disque/30.jpg", 30, AHEAD_BYTES));
        state.slow[1].ready_bytes = AHEAD_BYTES;
        assert!(state.next_to_read("/Volumes/Disque").is_none());

        // Dans l'ordre de la liste ; prendre un fichier libère une place.
        assert_eq!(state.next().unwrap().job().rank, 0);
        assert_eq!(
            state.next_to_read("/Volumes/NAS").unwrap().rank,
            AHEAD_FILES
        );
        state.power = Some("batterie");
        assert!(state.next_to_read("/Volumes/NAS").is_none());
        assert!(state.next_to_read("/Volumes/Absent").is_none());
    }

    #[test]
    fn la_lecture_d_avance_s_en_tient_au_debut_et_a_la_fin_des_videos() {
        let bench = Bench::new("avance");
        let block = 1024 * 1024;
        for (name, size, expected) in [
            ("vide.jpg", 0, 0),
            ("photo.jpg", 5 * block + 3, 5 * block + 3),
            ("courte.mov", 2 * block, 2 * block),
            ("longue.mov", 30 * block, 5 * block),
        ] {
            let path = bench.0.join(name);
            fs::File::create(&path)
                .unwrap()
                .set_len(size as u64)
                .unwrap();
            assert_eq!(read_ahead(&path).unwrap(), expected as u64, "{name}");
        }
        assert!(read_ahead(&bench.0.join("absent.jpg")).is_err());
    }

    #[test]
    fn le_rythme_choisit_le_nombre_de_photos_a_la_fois() {
        let count =
            |cores| [Pace::Discreet, Pace::Normal, Pace::Fast].map(|pace| workers_for(pace, cores));
        assert_eq!(count(8), [1, 2, 4]);
        assert_eq!(count(2), [1, 1, 2]);
        assert_eq!(count(24), [1, 3, 6]);
        let options: Options = serde_json::from_str(
            r#"{"enabled":true,"text":false,"onBattery":true,"pace":"discreet"}"#,
        )
        .unwrap();
        assert!(options.on_battery && options.pace == Pace::Discreet && !options.text);
    }

    #[test]
    fn une_vignette_tiree_de_l_image_analysee_a_les_memes_dimensions() {
        let bench = Bench::new("dimensions");
        for (width, height) in [(3000, 2000), (2000, 3001), (2401, 500), (300, 200)] {
            let path = bench.picture(&format!("{width}x{height}.bmp"), width, height);
            for size in [533, 600] {
                let direct = render(&path, size).unwrap();
                let shared =
                    encode_jpeg(&decode(&path, vision::ANALYSIS_SIZE).unwrap(), size).unwrap();
                assert!(
                    direct.width.abs_diff(shared.width) <= 1
                        && direct.height.abs_diff(shared.height) <= 1
                );
                assert!(shared.width.max(shared.height) <= size as usize);
            }
        }
    }

    #[test]
    fn une_seule_ouverture_donne_la_vignette_et_l_analyse() {
        let bench = Bench::new("ensemble");
        let path = bench.picture("a.bmp", 1800, 1200);
        let cache = bench.0.join("cache");
        let analysis = Analysis::default();
        analysis.enable(true);
        analysis.known(&bench.0.join("analyse.sqlite"));
        let (written, outcome) = prepare_one(&cache, &path, &job(&path, 600), true, &analysis);
        assert!(written > 0);
        if outcome == Outcome::Later {
            // Machine virtuelle sans les modèles d'Apple : le reste n'a pas de sens.
            eprintln!("Vision n’est pas disponible ici");
            return;
        }
        assert_eq!(
            prepare_one(&cache, &path, &job(&path, 600), true, &analysis),
            (0, Outcome::Done)
        );
        assert!(
            analysis
                .known(&bench.0.join("analyse.sqlite"))
                .contains_key(&*path.to_string_lossy())
        );

        // Plus de place pour les vignettes : l'analyse continue seule.
        let second = bench.picture("b.bmp", 1200, 900);
        let mut last = (0, Outcome::Later);
        // Le texte peut échouer pendant que macOS prépare ses modèles : trois essais au plus.
        for _ in 0..3 {
            last = prepare_one(&cache, &second, &job(&second, 600), false, &analysis);
            if last.1 == Outcome::Done {
                break;
            }
        }
        assert_eq!(last, (0, Outcome::Done));
        // Analyse en pause : les vignettes continuent seules.
        analysis.enable(false);
        let third = bench.picture("c.bmp", 900, 1200);
        let (written, outcome) = prepare_one(&cache, &third, &job(&third, 600), true, &analysis);
        assert!(written > 0 && outcome == Outcome::Later);
    }

    #[test]
    fn un_fichier_qui_n_est_pas_une_image_ne_bloque_rien() {
        let bench = Bench::new("faux");
        let path = bench.0.join("faux.jpg");
        fs::write(&path, b"ceci n'est pas une photo").unwrap();
        let analysis = Analysis::default();
        analysis.enable(true);
        analysis.known(&bench.0.join("analyse.sqlite"));
        for _ in 0..2 {
            assert_eq!(
                prepare_one(
                    &bench.0.join("cache"),
                    &path,
                    &job(&path, 600),
                    true,
                    &analysis
                ),
                (0, Outcome::Done)
            );
        }
        let absent = bench.0.join("absent.jpg");
        assert_eq!(
            prepare_one(
                &bench.0.join("cache"),
                &absent,
                &job(&absent, 600),
                true,
                &analysis
            ),
            (0, Outcome::Later)
        );
    }
}
