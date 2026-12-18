//! Vignettes des photos et des vidéos, fabriquées par macOS (ImageIO, AVFoundation) et gardées
//! sur le disque.
//!
//! L'interface les demande à l'adresse `thumb://localhost/<chemin encodé>?size=<pixels>`, où
//! `size` est le plus grand côté voulu. C'est bien plus rapide et économe que le décodage dans la
//! page. Les vignettes sont rangées dans ~/Library/Caches/<identifiant>/thumbnails.

use crate::files::AllowedRoots;
use serde::Serialize;
use std::collections::VecDeque;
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

fn render(path: &Path, max_pixel_size: u32) -> Option<Thumbnail> {
    if is_video(path) {
        render_video(path, max_pixel_size)
    } else {
        render_image(path, max_pixel_size)
    }
}

/// Encode une image en JPEG avec ImageIO.
#[cfg(target_os = "macos")]
fn encode_jpeg(image: &objc2_core_graphics::CGImage) -> Option<Thumbnail> {
    use objc2_core_foundation::{CFDictionary, CFMutableData, CFNumber, CFString, CFType};
    use objc2_core_graphics::CGImage;
    use objc2_image_io::{CGImageDestination, kCGImageDestinationLossyCompressionQuality};

    let width = CGImage::width(Some(image));
    let height = CGImage::height(Some(image));
    let data = CFMutableData::new(None, 0)?;
    let jpeg_type = CFString::from_static_str("public.jpeg");
    // SAFETY : options absentes.
    let destination = unsafe { CGImageDestination::with_data(&data, &jpeg_type, 1, None) }?;
    let quality = CFNumber::new_f64(0.82);
    // SAFETY : constante d'ImageIO, valeur numérique attendue.
    let properties = unsafe {
        CFDictionary::<CFString, CFType>::from_slices(
            &[kCGImageDestinationLossyCompressionQuality],
            &[&quality],
        )
    };
    // SAFETY : image et dictionnaire valides.
    unsafe { destination.add_image(image, Some(properties.as_opaque())) };
    // SAFETY : destination valide, une image ajoutée.
    if !unsafe { destination.finalize() } {
        return None;
    }
    Some(Thumbnail {
        jpeg: data.to_vec(),
        width,
        height,
    })
}

/// Photos : ImageIO lit JPEG, HEIC, PNG, TIFF, RAW…, applique l'orientation EXIF et décode
/// directement en petite taille.
#[cfg(target_os = "macos")]
fn render_image(path: &Path, max_pixel_size: u32) -> Option<Thumbnail> {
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
    let image = unsafe { source.thumbnail_at_index(0, Some(options.as_opaque())) }?;
    encode_jpeg(&image)
}

/// Vidéos : AVFoundation extrait une image vers le tiers de la vidéo (au plus à 1 s), rotation
/// appliquée. La fonction synchrone utilisée est dépréciée au profit d'une version asynchrone,
/// mais elle reste disponible et convient ici, puisqu'on est déjà hors du fil principal.
#[cfg(target_os = "macos")]
#[allow(deprecated)]
fn render_video(path: &Path, max_pixel_size: u32) -> Option<Thumbnail> {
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
        let image = generator
            .copyCGImageAtTime_actualTime_error(
                CMTime::with_seconds(seconds, 600),
                std::ptr::null_mut(),
            )
            .ok()?;
        encode_jpeg(&image)
    }
}

#[cfg(not(target_os = "macos"))]
fn render_image(_path: &Path, _max_pixel_size: u32) -> Option<Thumbnail> {
    None
}

#[cfg(not(target_os = "macos"))]
fn render_video(_path: &Path, _max_pixel_size: u32) -> Option<Thumbnail> {
    None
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

#[derive(Default)]
struct PreparationState {
    queue: VecDeque<(String, u32)>,
    total: usize,
    done: usize,
    paused: Option<&'static str>,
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
}

impl Preparation {
    fn lock(&self) -> MutexGuard<'_, PreparationState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

fn status_of(state: &PreparationState) -> PreparationStatus {
    PreparationStatus {
        done: state.done,
        total: state.total,
        paused: state.paused,
    }
}

fn emit_status<R: Runtime>(app: &AppHandle<R>, state: &mut PreparationState, force: bool) {
    let due = state
        .last_status
        .is_none_or(|last| last.elapsed() >= STATUS_INTERVAL);
    if force || due {
        state.last_status = Some(Instant::now());
        let _ = app.emit(PREPARATION_EVENT, status_of(state));
    }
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

/// Fabrique la vignette si elle n'est pas déjà dans le cache ; rend les octets écrits.
fn prepare_one(root: &Path, path: &Path, size: u32) -> u64 {
    let Ok(metadata) = fs::metadata(path) else {
        return 0;
    };
    let key = cache_key(path, &metadata, size);
    let shard = shard_dir(root, &key);
    if find_cached(&shard, &key).is_some() {
        return 0;
    }
    match std::panic::catch_unwind(|| render(path, size)) {
        Ok(Some(thumbnail)) => store(&shard, &key, &thumbnail),
        _ => 0,
    }
}

/// Pourquoi la préparation doit attendre : Mac sur batterie, ou en mode économie d'énergie.
fn power_pause() -> Option<&'static str> {
    if power::low_power_mode() {
        Some("économie d'énergie")
    } else if power::on_battery() {
        Some("batterie")
    } else {
        None
    }
}

fn prepare_loop<R: Runtime>(app: AppHandle<R>) {
    lower_priority();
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
    loop {
        // Attend du travail, puis le secteur.
        let (path, size) = {
            let mut state = preparation.lock();
            loop {
                if state.queue.is_empty() {
                    state = preparation
                        .wake
                        .wait(state)
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    continue;
                }
                if preparation.cache_bytes.load(Ordering::Relaxed) >= CACHE_TARGET_BYTES {
                    // Plus de place prévue : on s'arrête ici, le reste se fera à l'affichage.
                    state.queue.clear();
                    state.paused = Some("cache plein");
                    emit_status(&app, &mut state, true);
                    continue;
                }
                if let Some(reason) = power_pause() {
                    if state.paused != Some(reason) {
                        state.paused = Some(reason);
                        emit_status(&app, &mut state, true);
                    }
                    state = preparation
                        .wake
                        .wait_timeout(state, POWER_CHECK)
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .0;
                    continue;
                }
                if state.paused.is_some() {
                    state.paused = None;
                    emit_status(&app, &mut state, true);
                }
                if let Some(next) = state.queue.pop_front() {
                    break next;
                }
            }
        };
        // Les vignettes demandées par l'écran passent d'abord.
        wait_for_quiet_screen();
        // Vérifié ici plutôt qu'à la réception de la liste, pour ne pas bloquer l'interface.
        let written = match app.state::<AllowedRoots>().check(&path) {
            Ok(path) => prepare_one(&root, &path, size),
            Err(_) => 0,
        };
        preparation
            .cache_bytes
            .fetch_add(written, Ordering::Relaxed);
        let mut state = preparation.lock();
        state.done = (state.done + 1).min(state.total);
        let finished = state.done == state.total;
        emit_status(&app, &mut state, finished);
    }
}

/// Fils de préparation : basse priorité (« utility »), sur les cœurs économes quand il y en a.
#[cfg(target_os = "macos")]
fn lower_priority() {
    const QOS_CLASS_UTILITY: u32 = 0x11;
    unsafe extern "C" {
        fn pthread_set_qos_class_self_np(qos_class: u32, relative_priority: i32) -> i32;
    }
    // SAFETY : change seulement la priorité du fil courant.
    unsafe {
        pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0);
    }
}

#[cfg(not(target_os = "macos"))]
fn lower_priority() {}

#[cfg(target_os = "macos")]
mod power {
    use objc2_core_foundation::{CFRetained, CFString, CFType};
    use objc2_foundation::NSProcessInfo;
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
}

#[cfg(not(target_os = "macos"))]
mod power {
    pub fn on_battery() -> bool {
        false
    }
    pub fn low_power_mode() -> bool {
        false
    }
}

/// Remplace la liste à préparer (chemins et tailles demandées, dans l'ordre de la galerie).
#[tauri::command]
pub async fn prepare_thumbnails(
    app: AppHandle,
    preparation: State<'_, Preparation>,
    items: Vec<(String, u32)>,
) -> Result<PreparationStatus, String> {
    let queue: VecDeque<(String, u32)> = items
        .into_iter()
        .map(|(path, size)| (path, size.clamp(MIN_SIZE, MAX_SIZE)))
        .collect();
    let mut state = preparation.lock();
    state.total = queue.len();
    state.done = 0;
    state.queue = queue;
    if state.paused == Some("cache plein") {
        state.paused = None;
    }
    let wanted = std::thread::available_parallelism()
        .map(|count| count.get() / 4)
        .unwrap_or(1)
        .clamp(1, 3);
    while state.workers < wanted {
        state.workers += 1;
        let app = app.clone();
        let _ = std::thread::Builder::new()
            .name("vignettes-a-l-avance".into())
            .spawn(move || prepare_loop(app));
    }
    preparation.wake.notify_all();
    Ok(status_of(&state))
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
