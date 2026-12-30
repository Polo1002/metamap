//! Accès aux fichiers du Mac : lecture des dossiers ouverts, lecture partielle des fichiers,
//! Corbeille, enregistrement d'une copie retouchée et empreintes du contenu (doublons, fichiers
//! déplacés). La copie vers un autre dossier est dans `copy.rs`.
//!
//! Par sécurité, l'interface ne peut lire ou modifier que des fichiers situés dans un dossier que
//! l'utilisateur a lui-même ouvert (liste `AllowedRoots`).

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::UNIX_EPOCH;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};

/// Lecture partielle limitée : au-delà, l'interface lit en plusieurs fois.
const MAX_READ_BYTES: u64 = 64 * 1024 * 1024;

/// Dossiers « paquets » de macOS à ne pas parcourir : leur contenu n'est pas fait pour être rangé
/// à la main (photothèque Photos, catalogues Lightroom, bibliothèques iMovie, applications…).
const PACKAGE_EXTENSIONS: &[&str] = &[
    "photoslibrary",
    "photolibrary",
    "aplibrary",
    "migratedphotolibrary",
    "lrdata",
    "lrlibrary",
    "imovielibrary",
    "fcpbundle",
    "tvlibrary",
    "musiclibrary",
    "app",
    "bundle",
    "framework",
    "plugin",
];

#[derive(Default)]
pub struct AllowedRoots(RwLock<Vec<PathBuf>>);

impl AllowedRoots {
    fn allow(&self, root: &Path) {
        let mut roots = self
            .0
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if roots.iter().any(|known| root.starts_with(known)) {
            return;
        }
        roots.retain(|known| !known.starts_with(root));
        roots.push(root.to_path_buf());
    }

    /// Dossiers ouverts à cet instant, pour un travail fait à l'écart.
    pub(crate) fn snapshot(&self) -> Self {
        let roots = self
            .0
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Self(RwLock::new(roots.clone()))
    }

    /// Dossiers ouverts à cet instant.
    pub(crate) fn paths(&self) -> Vec<PathBuf> {
        self.0
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// Chemin réel du fichier s'il se trouve dans un dossier ouvert.
    pub fn check(&self, path: &str) -> Result<PathBuf, String> {
        let canonical = fs::canonicalize(path).map_err(|error| format!("{path} : {error}"))?;
        let roots = self
            .0
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if roots.iter().any(|root| canonical.starts_with(root)) {
            Ok(canonical)
        } else {
            Err(format!("{path} : fichier situé hors des dossiers ouverts"))
        }
    }
}

pub(crate) fn modified_ms(metadata: &fs::Metadata) -> f64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as f64)
        .unwrap_or(0.0)
}

fn to_slash_path(path: &Path) -> String {
    path.components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn is_package(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, extension)| {
        PACKAGE_EXTENSIONS.contains(&extension.to_lowercase().as_str())
    })
}

/// Nom des dossiers où macOS range les données de MetaMap (vignettes, bibliothèque, sauvegardes),
/// et début du nom de ceux de sa copie d'essai.
const OWN_FOLDER: &str = "com.polo1002.metamap";

/// Dossier de MetaMap : lire ses propres vignettes en fabriquerait de nouvelles, sans fin.
fn is_own_folder(name: &str) -> bool {
    name.strip_prefix(OWN_FOLDER)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
}

/// Dossier « Bibliothèque » de macOS, d'un utilisateur, du Mac ou d'une copie d'un autre Mac : les
/// applications y gardent leurs fichiers. Un dossier de photos nommé « Library » n'en est pas un.
fn is_system_library(dir: &Path, name: &str) -> bool {
    name == "Library"
        && ["Application Support", "Preferences"]
            .iter()
            .all(|expected| dir.join(expected).is_dir())
}

/// Sous-dossier à ne pas parcourir : caché, paquet, ou réservé à macOS et aux applications.
pub(crate) fn skips_folder(dir: &Path) -> bool {
    let Some(name) = dir.file_name().map(|name| name.to_string_lossy()) else {
        return false;
    };
    name.starts_with('.')
        || is_package(&name)
        || is_own_folder(&name)
        || is_system_library(dir, &name)
}

/// La lecture de `root` saute-t-elle `folder`, ou un des dossiers qui y mènent ? `root` lui-même ne
/// compte pas : un dossier que l'utilisateur ouvre exprès est toujours lu.
pub fn is_skipped(root: &Path, folder: &Path) -> bool {
    folder.starts_with(root)
        && folder
            .ancestors()
            .take_while(|dir| *dir != root)
            .any(skips_folder)
}

/// Lire `root` lit-il aussi `path` ? Sinon (iCloud Drive ou Google Drive, rangés dans
/// « Bibliothèque »), ce dossier est suivi à part.
#[tauri::command]
pub async fn folder_covers(root: String, path: String) -> bool {
    let (root, path) = (Path::new(&root), Path::new(&path));
    path.starts_with(root) && !is_skipped(root, path)
}

// ---------------------------------------------------------------------------
// Présence du disque : « absent » ne doit jamais être pris pour « supprimé »
// ---------------------------------------------------------------------------

/// Dossier où macOS place les disques, cartes et clés branchés.
pub(crate) const VOLUMES: &str = "/Volumes";

/// Numéro du volume qui contient ce chemin (il change quand un autre disque prend sa place).
#[cfg(unix)]
fn device_of(path: &Path) -> io::Result<u64> {
    use std::os::unix::fs::MetadataExt;
    Ok(fs::metadata(path)?.dev())
}

#[cfg(not(unix))]
fn device_of(path: &Path) -> io::Result<u64> {
    fs::metadata(path).map(|_| 0)
}

/// Numéro du volume d'un dossier ouvert. Un disque débranché peut laisser derrière lui un dossier
/// vide dans `volumes` : il est alors sur le disque du Mac, et compte comme absent.
pub(crate) fn mounted_device(root: &Path, volumes: &Path) -> io::Result<u64> {
    let device = device_of(root)?;
    let under_volumes = root != volumes && root.starts_with(volumes);
    if under_volumes && device_of(volumes).is_ok_and(|mac| mac == device) {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "le disque n’est pas branché",
        ));
    }
    Ok(device)
}

/// Le dossier est-il toujours là, sur le même volume ? Demandé quand des fichiers deviennent
/// illisibles : si le disque est parti, ce ne sont pas les fichiers qui sont en cause.
#[tauri::command]
pub async fn folder_present(
    roots: State<'_, AllowedRoots>,
    path: String,
    device: u64,
) -> Result<bool, String> {
    Ok(roots
        .check(&path)
        .ok()
        .and_then(|root| mounted_device(&root, Path::new(VOLUMES)).ok())
        .is_some_and(|current| current == device))
}

/// Le dossier suivi a-t-il été déplacé, renommé ou supprimé ? Il faut que son dossier parent soit
/// toujours là, sur un disque branché : sinon c'est le disque, ou le service en ligne, qui manque.
fn is_gone(folder: &Path, volumes: &Path) -> bool {
    let Some(parent) = folder.parent() else {
        return false;
    };
    let is_disk = parent == volumes || parent.ends_with("Library/CloudStorage");
    !is_disk
        && mounted_device(parent, volumes).is_ok()
        && fs::symlink_metadata(folder).is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
}

#[tauri::command]
pub async fn folder_gone(path: String) -> bool {
    is_gone(Path::new(&path), Path::new(VOLUMES))
}

/// Noms des fichiers de chaque dossier, sans ses sous-dossiers : pour trouver ce qui accompagne une
/// photo (retouches, informations). Liste vide pour un dossier illisible ou qui n'est pas ouvert.
#[tauri::command]
pub async fn folder_names(
    roots: State<'_, AllowedRoots>,
    paths: Vec<String>,
) -> Result<Vec<Vec<String>>, String> {
    let names = |path: &String| -> Vec<String> {
        let Ok(folder) = roots.check(path) else {
            return Vec::new();
        };
        let entries = fs::read_dir(folder).into_iter().flatten().flatten();
        entries
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| !name.starts_with('.'))
            .collect()
    };
    Ok(paths.iter().map(names).collect())
}

// ---------------------------------------------------------------------------
// Lecture d'un dossier
// ---------------------------------------------------------------------------

/// Pourquoi un dossier n'a pas pu être lu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ScanProblem {
    /// Dossier introuvable, ou disque débranché (même en cours de lecture).
    Missing,
    /// macOS refuse l'accès.
    Denied,
    NotFolder,
    /// Erreur de lecture du disque.
    Unreadable,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanError {
    kind: ScanProblem,
    message: String,
}

impl ScanError {
    fn new(path: &Path, error: &io::Error) -> Self {
        let kind = match error.kind() {
            io::ErrorKind::NotFound => ScanProblem::Missing,
            io::ErrorKind::PermissionDenied => ScanProblem::Denied,
            io::ErrorKind::NotADirectory => ScanProblem::NotFolder,
            _ => ScanProblem::Unreadable,
        };
        Self {
            kind,
            message: format!("{} : {error}", path.display()),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFile {
    /// Chemin relatif au dossier ouvert, avec des « / ».
    rel: String,
    size: u64,
    modified: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    /// Chemin absolu réel du dossier.
    root: String,
    name: String,
    /// Numéro du volume, à redonner à `folder_present`.
    device: u64,
    files: Vec<ScannedFile>,
    /// Sous-dossiers illisibles (chemins relatifs) : leur contenu est inconnu, pas supprimé.
    unreadable: Vec<String>,
}

/// Contenu direct d'un dossier : photos et vidéos, et sous-dossiers à parcourir.
struct Listing {
    files: Vec<(PathBuf, fs::Metadata)>,
    folders: Vec<PathBuf>,
    /// Faux si une partie du dossier n'a pas pu être lue.
    complete: bool,
}

/// Liste un dossier. Si le disque est débranché à ce moment-là, la fermeture du dossier échoue, et
/// la bibliothèque standard panique : cette panique devient ici une erreur de lecture. Le dossier
/// est refermé avant de passer aux suivants, car deux paniques à la fois fermeraient l'application.
fn list_folder(dir: &Path, extensions: &HashSet<String>) -> io::Result<Listing> {
    std::panic::catch_unwind(|| read_entries(dir, extensions))
        .unwrap_or_else(|_| Err(io::Error::other("le disque ne répond plus")))
}

fn read_entries(dir: &Path, extensions: &HashSet<String>) -> io::Result<Listing> {
    let mut listing = Listing {
        files: Vec::new(),
        folders: Vec::new(),
        complete: true,
    };
    for entry in fs::read_dir(dir)? {
        let Ok(entry) = entry else {
            listing.complete = false;
            break;
        };
        let name = entry.file_name();
        let name = name.to_string_lossy();
        // Fichiers cachés, dont les « ._IMG_0001.JPG » créés par macOS sur les disques externes.
        if name.starts_with('.') {
            continue;
        }
        // Les liens symboliques sont ignorés : ils pourraient mener hors du dossier ou en boucle.
        let Some(file_type) = unless_deleted(entry.file_type(), &mut listing.complete) else {
            continue;
        };
        let path = entry.path();
        if file_type.is_dir() {
            if !skips_folder(&path) {
                listing.folders.push(path);
            }
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let extension = path
            .extension()
            .map(|extension| extension.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if !extensions.contains(&extension) {
            continue;
        }
        if let Some(metadata) = unless_deleted(entry.metadata(), &mut listing.complete) {
            listing.files.push((path, metadata));
        }
    }
    Ok(listing)
}

/// Parcourt `dir`. Une erreur signifie que `dir` n'a pas pu être lu. Un dossier lu en partie
/// seulement est noté dans `unreadable` (chemin vide pour `root`), et le parcours continue.
fn walk(
    dir: &Path,
    root: &Path,
    extensions: &HashSet<String>,
    out: &mut Vec<ScannedFile>,
    unreadable: &mut Vec<String>,
) -> io::Result<()> {
    let listing = list_folder(dir, extensions)?;
    if !listing.complete {
        note_unreadable(dir, root, unreadable);
    }
    for (path, metadata) in listing.files {
        if let Ok(rel) = path.strip_prefix(root) {
            out.push(ScannedFile {
                rel: to_slash_path(rel),
                size: metadata.len(),
                modified: modified_ms(&metadata),
            });
        }
    }
    for folder in listing.folders {
        let mut readable = true;
        let walked = walk(&folder, root, extensions, out, unreadable);
        unless_deleted(walked, &mut readable);
        if !readable {
            note_unreadable(&folder, root, unreadable);
        }
    }
    Ok(())
}

fn note_unreadable(dir: &Path, root: &Path, unreadable: &mut Vec<String>) {
    if let Ok(rel) = dir.strip_prefix(root) {
        unreadable.push(to_slash_path(rel));
    }
}

/// Un élément supprimé pendant le parcours est simplement absent ; toute autre erreur met
/// `readable` à faux. Si c'est le disque qui est parti, `read_folder` le voit à la fin.
fn unless_deleted<T>(result: io::Result<T>, readable: &mut bool) -> Option<T> {
    match result {
        Ok(value) => Some(value),
        Err(error) => {
            if error.kind() != io::ErrorKind::NotFound {
                *readable = false;
            }
            None
        }
    }
}

/// Lit un dossier et ses sous-dossiers. La liste n'est rendue que si le disque est resté branché du
/// début à la fin : une liste incomplète ferait croire que des photos ont été supprimées.
fn read_folder(
    path: &Path,
    volumes: &Path,
    extensions: &HashSet<String>,
) -> Result<ScanResult, ScanError> {
    let failed = |error: io::Error| ScanError::new(path, &error);
    let root = fs::canonicalize(path).map_err(failed)?;
    let device = mounted_device(&root, volumes).map_err(failed)?;
    let mut files = Vec::new();
    let mut unreadable = Vec::new();
    let own = root
        .iter()
        .any(|name| is_own_folder(&name.to_string_lossy()));
    let walked = if own {
        Ok(())
    } else {
        walk(&root, &root, extensions, &mut files, &mut unreadable)
    };
    // Le disque d'abord : débranché, il explique toutes les autres erreurs.
    if mounted_device(&root, volumes).map_err(failed)? != device {
        return Err(failed(io::Error::new(
            io::ErrorKind::NotFound,
            "le disque a changé pendant la lecture",
        )));
    }
    walked.map_err(failed)?;
    files.sort_by(|a, b| a.rel.cmp(&b.rel));
    let name = root
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string_lossy().into_owned());
    Ok(ScanResult {
        root: root.to_string_lossy().into_owned(),
        name,
        device,
        files,
        unreadable,
    })
}

#[tauri::command]
pub async fn scan_folder(
    app: AppHandle,
    roots: State<'_, AllowedRoots>,
    path: String,
    extensions: Vec<String>,
) -> Result<ScanResult, ScanError> {
    let extensions: HashSet<String> = extensions
        .into_iter()
        .map(|extension| extension.to_lowercase())
        .collect();
    let unexpected = |message: String| ScanError {
        kind: ScanProblem::Unreadable,
        message,
    };
    let scan = tauri::async_runtime::spawn_blocking(move || {
        read_folder(Path::new(&path), Path::new(VOLUMES), &extensions)
    })
    .await
    .map_err(|error| unexpected(error.to_string()))??;

    let root = Path::new(&scan.root);
    roots.allow(root);
    app.asset_protocol_scope()
        .allow_directory(root, true)
        .map_err(|error| unexpected(error.to_string()))?;
    Ok(scan)
}

// ---------------------------------------------------------------------------
// Lecture partielle (métadonnées)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn read_file_range(
    roots: State<'_, AllowedRoots>,
    path: String,
    start: u64,
    end: u64,
) -> Result<Response, String> {
    let path = roots.check(&path)?;
    let length = end.saturating_sub(start).min(MAX_READ_BYTES);
    let mut file = fs::File::open(&path).map_err(|error| error.to_string())?;
    file.seek(SeekFrom::Start(start))
        .map_err(|error| error.to_string())?;
    let mut buffer = Vec::with_capacity(length as usize);
    file.take(length)
        .read_to_end(&mut buffer)
        .map_err(|error| error.to_string())?;
    Ok(Response::new(buffer))
}

// ---------------------------------------------------------------------------
// Corbeille du Mac
// ---------------------------------------------------------------------------

/// Fichier à mettre à la Corbeille, tel que MetaMap l'a lu.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashRequest {
    path: String,
    size: u64,
    modified: f64,
}

/// Pourquoi un fichier est resté en place.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TrashProblem {
    /// Fichier ou disque absent.
    Missing,
    /// Un autre fichier se trouve à cette adresse (autre carte du même nom, fichier modifié).
    Changed,
    /// Refusé par macOS : fichier verrouillé, disque en lecture seule ou sans Corbeille.
    Refused,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashOutcome {
    path: String,
    problem: Option<TrashProblem>,
    message: Option<String>,
}

/// Vérifie que le fichier est toujours celui que MetaMap a lu (même taille, même date) : deux
/// cartes d'appareil photo portent souvent les mêmes noms de disque et de fichiers.
pub(crate) fn check_unchanged(
    path: &Path,
    size: u64,
    modified: f64,
) -> Result<(), (TrashProblem, String)> {
    let metadata =
        fs::metadata(path).map_err(|error| (TrashProblem::Missing, error.to_string()))?;
    if metadata.len() == size && modified_ms(&metadata) == modified {
        Ok(())
    } else {
        Err((
            TrashProblem::Changed,
            "le fichier a changé depuis sa lecture".into(),
        ))
    }
}

#[cfg(target_os = "macos")]
fn trash_item(path: &Path) -> Result<(), String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|error| error.localizedDescription().to_string())
}

#[cfg(not(target_os = "macos"))]
fn trash_item(_path: &Path) -> Result<(), String> {
    Err("La Corbeille n’est disponible que sur Mac".into())
}

#[tauri::command]
pub async fn move_to_trash(
    roots: State<'_, AllowedRoots>,
    files: Vec<TrashRequest>,
) -> Result<Vec<TrashOutcome>, String> {
    Ok(files
        .into_iter()
        .map(|file| {
            let moved = roots
                .check(&file.path)
                .map_err(|message| (TrashProblem::Missing, message))
                .and_then(|canonical| {
                    check_unchanged(&canonical, file.size, file.modified)?;
                    trash_item(&canonical).map_err(|message| (TrashProblem::Refused, message))
                });
            let (problem, message) = moved.err().unzip();
            TrashOutcome {
                path: file.path,
                problem,
                message,
            }
        })
        .collect())
}

// ---------------------------------------------------------------------------
// Écriture de nouveaux fichiers (jamais d'écrasement)
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WrittenFile {
    path: String,
    size: u64,
    modified: f64,
}

/// Nom de fichier sans séparateur ni caractère réservé, et qui ne commence pas par un point.
fn sanitize_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|character| {
            if matches!(character, '/' | ':' | '\\' | '\0') {
                '-'
            } else {
                character
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').to_string();
    if cleaned.is_empty() {
        "Sans titre".into()
    } else {
        cleaned
    }
}

/// Crée le fichier sans jamais écraser : « Nom.jpg », puis « Nom 2.jpg », « Nom 3.jpg »…
fn create_unique(dir: &Path, name: &str) -> Result<(PathBuf, fs::File), String> {
    let name = sanitize_file_name(name);
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem.to_string(), format!(".{extension}")),
        _ => (name.clone(), String::new()),
    };
    for attempt in 1..10_000 {
        let candidate = if attempt == 1 {
            dir.join(&name)
        } else {
            dir.join(format!("{stem} {attempt}{extension}"))
        };
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => return Ok((candidate, file)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.to_string()),
        }
    }
    Err("Impossible de trouver un nom de fichier libre".into())
}

fn written(path: &Path) -> Result<WrittenFile, String> {
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    Ok(WrittenFile {
        path: path.to_string_lossy().into_owned(),
        size: metadata.len(),
        modified: modified_ms(&metadata),
    })
}

fn header(request: &Request<'_>, name: &str) -> Result<String, String> {
    let value = request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| format!("En-tête {name} manquant"))?;
    percent_encoding::percent_decode_str(value)
        .decode_utf8()
        .map(|decoded| decoded.into_owned())
        .map_err(|error| error.to_string())
}

/// Enregistre une copie (photo retouchée) dans le dossier du fichier d'origine.
#[tauri::command]
pub async fn save_next_to(
    roots: State<'_, AllowedRoots>,
    request: Request<'_>,
) -> Result<WrittenFile, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Contenu de l’image manquant".into());
    };
    let original = roots.check(&header(&request, "x-original")?)?;
    let name = header(&request, "x-name")?;
    let dir = original.parent().ok_or("Dossier introuvable")?;
    let (path, mut file) = create_unique(dir, &name)?;
    if let Err(error) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        let _ = fs::remove_file(&path);
        return Err(error.to_string());
    }
    drop(file);
    // Une photo sans date de prise de vue est classée à la date de son fichier : la copie la garde.
    if let Ok(metadata) = fs::metadata(&original) {
        crate::copy::keep_dates(&path, &metadata);
    }
    written(&path)
}

// ---------------------------------------------------------------------------
// Empreinte du contenu (doublons)
// ---------------------------------------------------------------------------

/// Empreinte SHA-256 du contenu d'un fichier, en hexadécimal.
pub(crate) fn hash_file_while(path: &Path, wanted: &dyn Fn() -> bool) -> std::io::Result<String> {
    let mut file = fs::File::open(path)?;
    crate::copy::details::skip_cache(&file);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        if !wanted() {
            return Err(std::io::ErrorKind::Interrupted.into());
        }
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

/// Au-delà de `READ_WHOLE`, seuls le début, le milieu et la fin du fichier sont lus.
const SAMPLE: u64 = 1024 * 1024;
pub(crate) const READ_WHOLE: u64 = 4 * SAMPLE;

/// Empreinte rapide, pour reconnaître un fichier déplacé, renommé ou en double : sa taille, puis tout son contenu,
/// ou trois morceaux d'un mégaoctet pour un gros fichier. Même calcul que `src/lib/fileIdentity.ts`.
fn identify_file(path: &Path) -> io::Result<String> {
    let mut file = fs::File::open(path)?;
    let size = file.metadata()?.len();
    let mut hasher = Sha256::new();
    hasher.update(size.to_be_bytes());
    let parts = if size <= READ_WHOLE {
        vec![(0, size)]
    } else {
        vec![
            (0, SAMPLE),
            ((size - SAMPLE) / 2, SAMPLE),
            (size - SAMPLE, SAMPLE),
        ]
    };
    for (start, length) in parts {
        let mut bytes = vec![0u8; length as usize];
        file.seek(SeekFrom::Start(start))?;
        file.read_exact(&mut bytes)?;
        hasher.update(&bytes);
    }
    let digest = hasher.finalize();
    Ok(digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

/// Empreintes des fichiers, dans l'ordre demandé ; `None` pour un fichier illisible ou situé hors
/// des dossiers ouverts. `stoppable` : recherche de doublons, que `stop_duplicates` interrompt.
#[tauri::command]
pub async fn identify_files(
    roots: State<'_, AllowedRoots>,
    paths: Vec<String>,
    stoppable: Option<bool>,
) -> Result<Vec<Option<String>>, String> {
    let checked: Vec<Option<PathBuf>> = paths.iter().map(|path| roots.check(path).ok()).collect();
    let turn = crate::duplicates::Turn::now();
    let wanted = move || stoppable != Some(true) || turn.is_current();
    tauri::async_runtime::spawn_blocking(move || {
        checked
            .into_iter()
            .map(|path| {
                if !wanted() {
                    return Err("recherche arrêtée".to_string());
                }
                Ok(path.and_then(|path| identify_file(&path).ok()))
            })
            .collect()
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Dossiers passés au lancement (`open -a MetaMap --args ~/Photos`).
#[tauri::command]
pub fn launch_paths() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|argument| !argument.starts_with('-') && Path::new(argument).is_dir())
        .collect()
}

/// Enregistre un texte (export CSV…) là où l'utilisateur le choisit. Renvoie le chemin, ou rien si
/// l'on annule. Le fichier est choisi dans la fenêtre d'enregistrement du Mac : pas besoin qu'il soit
/// dans un dossier ouvert.
#[tauri::command]
pub async fn save_text_file(
    app: AppHandle,
    title: String,
    file_name: String,
    filter_name: String,
    extension: String,
    contents: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let mut dialog = app
        .dialog()
        .file()
        .set_title(title)
        .set_file_name(file_name)
        .add_filter(filter_name, &[extension.as_str()]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let Some(choice) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let path = choice.into_path().map_err(|error| error.to_string())?;
    let partial = path.with_extension("metamap-partiel");
    fs::write(&partial, contents.as_bytes())
        .and_then(|()| fs::rename(&partial, &path))
        .map_err(|error| {
            let _ = fs::remove_file(&partial);
            format!("{} : {error}", path.display())
        })?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Dossier d'essai vide, au chemin réel (/var est un lien sur Mac).
    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("metamap-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    fn jpg() -> HashSet<String> {
        HashSet::from(["jpg".to_string()])
    }

    fn rels(scan: &ScanResult) -> Vec<&str> {
        scan.files.iter().map(|file| file.rel.as_str()).collect()
    }

    fn problem(result: Result<ScanResult, ScanError>) -> ScanProblem {
        result.err().expect("lecture refusée attendue").kind
    }

    #[test]
    fn reads_a_folder() {
        let dir = temp_dir("lecture");
        fs::create_dir_all(dir.join("2024")).unwrap();
        fs::write(dir.join("2024/a.JPG"), b"a").unwrap();
        fs::write(dir.join("b.jpg"), b"bb").unwrap();
        fs::write(dir.join("notes.txt"), b"x").unwrap();
        let scan = read_folder(&dir, Path::new(VOLUMES), &jpg()).unwrap();
        assert_eq!(rels(&scan), ["2024/a.JPG", "b.jpg"]);
        assert!(scan.unreadable.is_empty());
        assert_eq!(scan.device, device_of(&dir).unwrap());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn tells_missing_from_not_a_folder() {
        let dir = temp_dir("absent");
        let volumes = Path::new(VOLUMES);
        fs::write(dir.join("a.jpg"), b"a").unwrap();
        assert_eq!(
            problem(read_folder(&dir.join("parti"), volumes, &jpg())),
            ScanProblem::Missing
        );
        assert_eq!(
            problem(read_folder(&dir.join("a.jpg"), volumes, &jpg())),
            ScanProblem::NotFolder
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Dossier personnel suivi en entier : ni les fichiers des applications, ni les vignettes de
    /// MetaMap (elle en fabriquerait des vignettes, sans fin).
    #[test]
    fn a_home_folder_is_read_without_its_library() {
        let home = temp_dir("maison");
        let volumes = Path::new(VOLUMES);
        let thumbnails = "Library/Caches/com.polo1002.metamap/thumbnails/0a";
        let drive = "Library/CloudStorage/Drive/Photos";
        for folder in [
            "Library/Application Support/Autre",
            "Library/Preferences",
            thumbnails,
            drive,
            "Images/Library",
            "Sauvegarde/com.polo1002.metamap.mesures",
        ] {
            fs::create_dir_all(home.join(folder)).unwrap();
            fs::write(home.join(folder).join("a.jpg"), b"a").unwrap();
        }
        // Un dossier de photos nommé « Library » est lu comme les autres.
        let scan = read_folder(&home, volumes, &jpg()).unwrap();
        assert_eq!(rels(&scan), ["Images/Library/a.jpg"]);
        assert!(scan.unreadable.is_empty());

        // Un dossier de « Bibliothèque » ouvert exprès est lu, sauf ceux de MetaMap.
        assert_eq!(
            rels(&read_folder(&home.join(drive), volumes, &jpg()).unwrap()),
            ["a.jpg"]
        );
        for own in ["Library/Caches", thumbnails] {
            let scan = read_folder(&home.join(own), volumes, &jpg()).unwrap();
            assert!(scan.files.is_empty(), "{own}");
        }

        // La même règle sert à suivre à part un dossier que le dossier personnel ne lit pas.
        assert!(is_skipped(&home, &home.join(drive)));
        assert!(!is_skipped(&home, &home.join("Images/Library")));
        assert!(!is_skipped(&home.join(drive), &home.join(drive)));
        assert!(!is_skipped(&home, &home));
        fs::remove_dir_all(&home).unwrap();
    }

    /// Disque débranché : le dossier vide resté dans /Volumes n'est pas un disque vidé.
    #[test]
    fn a_folder_left_by_an_unplugged_disk_is_missing() {
        let volumes = temp_dir("volumes");
        let left = volumes.join("Photos");
        fs::create_dir_all(&left).unwrap();
        assert_eq!(
            problem(read_folder(&left, &volumes, &jpg())),
            ScanProblem::Missing
        );
        // Ailleurs, le même dossier vide est bien un dossier vide.
        let scan = read_folder(&left, Path::new(VOLUMES), &jpg()).unwrap();
        assert!(scan.files.is_empty());
        fs::remove_dir_all(&volumes).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_refused_folder_is_not_an_empty_one() {
        use std::os::unix::fs::PermissionsExt;
        let lock = |path: &Path, mode| {
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
        };
        let dir = temp_dir("refus");
        let private = dir.join("Privé");
        fs::create_dir_all(&private).unwrap();
        fs::write(dir.join("a.jpg"), b"a").unwrap();
        fs::write(private.join("b.jpg"), b"b").unwrap();

        // Un sous-dossier refusé est signalé, sans empêcher de lire le reste.
        lock(&private, 0o000);
        let scan = read_folder(&dir, Path::new(VOLUMES), &jpg()).unwrap();
        assert_eq!(rels(&scan), ["a.jpg"]);
        assert_eq!(scan.unreadable, ["Privé"]);
        // Le dossier ouvert lui-même refusé : c'est une erreur, pas un dossier vide.
        assert_eq!(
            problem(read_folder(&private, Path::new(VOLUMES), &jpg())),
            ScanProblem::Denied
        );
        lock(&private, 0o755);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_the_file_that_was_read_goes_to_the_trash() {
        let dir = temp_dir("corbeille");
        let path = dir.join("IMG_0001.jpg");
        fs::write(&path, b"carte A").unwrap();
        let metadata = fs::metadata(&path).unwrap();
        let (size, modified) = (metadata.len(), modified_ms(&metadata));
        assert!(check_unchanged(&path, size, modified).is_ok());
        let refused = |size, modified| check_unchanged(&path, size, modified).unwrap_err().0;
        assert_eq!(refused(size + 1, modified), TrashProblem::Changed);
        assert_eq!(refused(size, modified - 1000.0), TrashProblem::Changed);
        fs::remove_file(&path).unwrap();
        assert_eq!(refused(size, modified), TrashProblem::Missing);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Essai sur un vrai volume : ouvre `METAMAP_VOLUME`, attend qu'il soit débranché, puis le relit.
    /// `METAMAP_VOLUME=/Volumes/Essai cargo test --lib debranchement -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn debranchement() {
        let volume = PathBuf::from(std::env::var("METAMAP_VOLUME").expect("METAMAP_VOLUME"));
        let scan = read_folder(&volume, Path::new(VOLUMES), &jpg()).unwrap();
        println!("branché : {} fichiers", scan.files.len());
        assert_ne!(scan.device, device_of(Path::new(VOLUMES)).unwrap());
        // Relu sans arrêt : chaque lecture est complète, ou signale l'absence ; jamais entre les deux.
        let started = std::time::Instant::now();
        let mut complete = 0;
        loop {
            match read_folder(&volume, Path::new(VOLUMES), &jpg()) {
                Ok(again) => {
                    assert_eq!(again.files.len(), scan.files.len(), "liste incomplète");
                    assert!(again.unreadable.is_empty(), "{:?}", again.unreadable);
                    complete += 1;
                }
                Err(error) => {
                    println!("après {complete} lectures : {error:?}");
                    assert_eq!(error.kind, ScanProblem::Missing);
                    break;
                }
            }
            assert!(started.elapsed().as_secs() < 60, "jamais débranché");
        }
    }

    /// Mêmes valeurs dans `src/lib/fileIdentity.test.ts` : la version web et l'application doivent
    /// reconnaître les mêmes fichiers.
    #[test]
    fn identifies_a_file_by_size_and_samples() {
        let dir = temp_dir("identite");
        let path = dir.join("a.jpg");
        let content = |length: usize| -> Vec<u8> { (0..length).map(|i| (i % 251) as u8).collect() };
        fs::write(&path, content(1000)).unwrap();
        let small = identify_file(&path).unwrap();
        let mut large = content(5_000_000);
        fs::write(&path, &large).unwrap();
        let first = identify_file(&path).unwrap();
        println!("{small} {first}");
        assert_eq!(small, "5362b7ccabd82b96f2cb8f7704c52f92");
        assert_eq!(first, "f81b15aad53586a44c89d2f696c40a9b");
        // Milieu et fin comptent aussi.
        for index in [2_500_000, 4_999_999] {
            large[index] ^= 1;
            fs::write(&path, &large).unwrap();
            assert_ne!(identify_file(&path).unwrap(), first);
            large[index] ^= 1;
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn tells_a_renamed_folder_from_an_unplugged_disk() {
        let dir = temp_dir("parti");
        let volumes = dir.join("Volumes");
        fs::create_dir_all(volumes.join("Disque")).unwrap();
        fs::create_dir_all(dir.join("Library/CloudStorage")).unwrap();
        fs::create_dir_all(dir.join("Photos/2024")).unwrap();
        assert!(is_gone(&dir.join("Photos/2023"), &volumes));
        assert!(!is_gone(&dir.join("Photos/2024"), &volumes));
        // Le parent manque aussi : on ne sait pas.
        assert!(!is_gone(&dir.join("Ailleurs/2024"), &volumes));
        // Disque absent, ou dont il ne reste qu'un dossier vide ; service en ligne arrêté.
        assert!(!is_gone(&volumes.join("Carte"), &volumes));
        assert!(!is_gone(&volumes.join("Disque/DCIM"), &volumes));
        assert!(!is_gone(&dir.join("Library/CloudStorage/Drive"), &volumes));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn hashes_file_contents() {
        let dir = temp_dir("empreinte");
        let path = dir.join("abc.txt");
        fs::write(&path, b"abc").unwrap();
        assert_eq!(
            hash_file_while(&path, &|| true).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        fs::remove_dir_all(&dir).unwrap();
    }
}
