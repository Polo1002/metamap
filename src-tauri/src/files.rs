//! Accès aux fichiers du Mac : lecture des dossiers ouverts, lecture partielle des fichiers,
//! Corbeille, enregistrement d'une copie retouchée et copie vers un autre dossier.
//!
//! Par sécurité, l'interface ne peut lire ou modifier que des fichiers situés dans un dossier que
//! l'utilisateur a lui-même ouvert (liste `AllowedRoots`).

use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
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

fn modified_ms(metadata: &fs::Metadata) -> f64 {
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

// ---------------------------------------------------------------------------
// Lecture d'un dossier
// ---------------------------------------------------------------------------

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
    files: Vec<ScannedFile>,
}

fn walk(dir: &Path, root: &Path, extensions: &HashSet<String>, out: &mut Vec<ScannedFile>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        // Fichiers cachés, dont les « ._IMG_0001.JPG » créés par macOS sur les disques externes.
        if name.starts_with('.') {
            continue;
        }
        // Les liens symboliques sont ignorés : ils pourraient mener hors du dossier ou en boucle.
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if file_type.is_dir() {
            if !is_package(&name) {
                walk(&path, root, extensions, out);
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
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        out.push(ScannedFile {
            rel: to_slash_path(rel),
            size: metadata.len(),
            modified: modified_ms(&metadata),
        });
    }
}

#[tauri::command]
pub async fn scan_folder(
    app: AppHandle,
    roots: State<'_, AllowedRoots>,
    path: String,
    extensions: Vec<String>,
) -> Result<ScanResult, String> {
    let root = fs::canonicalize(&path).map_err(|error| format!("{path} : {error}"))?;
    if !root.is_dir() {
        return Err(format!("{path} n’est pas un dossier"));
    }
    let extensions: HashSet<String> = extensions
        .into_iter()
        .map(|extension| extension.to_lowercase())
        .collect();

    let walk_root = root.clone();
    let mut files = tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        walk(&walk_root, &walk_root, &extensions, &mut out);
        out
    })
    .await
    .map_err(|error| error.to_string())?;
    files.sort_by(|a, b| a.rel.cmp(&b.rel));

    roots.allow(&root);
    app.asset_protocol_scope()
        .allow_directory(&root, true)
        .map_err(|error| error.to_string())?;

    let name = root
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string_lossy().into_owned());
    Ok(ScanResult {
        root: root.to_string_lossy().into_owned(),
        name,
        files,
    })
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashOutcome {
    path: String,
    error: Option<String>,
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
    paths: Vec<String>,
) -> Result<Vec<TrashOutcome>, String> {
    Ok(paths
        .into_iter()
        .map(|path| {
            let error = roots
                .check(&path)
                .and_then(|canonical| trash_item(&canonical))
                .err();
            TrashOutcome { path, error }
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
    written(&path)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyOutcome {
    copied: usize,
    failed: Vec<String>,
}

/// Copie des fichiers vers un dossier choisi par l'utilisateur (sans écraser).
#[tauri::command]
pub async fn copy_files(
    roots: State<'_, AllowedRoots>,
    paths: Vec<String>,
    destination: String,
) -> Result<CopyOutcome, String> {
    let destination = PathBuf::from(destination);
    if !destination.is_dir() {
        return Err("Le dossier de destination est introuvable".into());
    }
    let mut copied = 0;
    let mut failed = Vec::new();
    for path in paths {
        let result = roots.check(&path).and_then(|source| {
            let name = source
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            let (target, mut output) = create_unique(&destination, &name)?;
            let mut input = fs::File::open(&source).map_err(|error| error.to_string())?;
            std::io::copy(&mut input, &mut output).map_err(|error| {
                let _ = fs::remove_file(&target);
                error.to_string()
            })?;
            Ok(())
        });
        match result {
            Ok(()) => copied += 1,
            Err(_) => failed.push(path),
        }
    }
    Ok(CopyOutcome { copied, failed })
}

/// Dossiers passés au lancement (`open -a MetaMap --args ~/Photos`).
#[tauri::command]
pub fn launch_paths() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|argument| !argument.starts_with('-') && Path::new(argument).is_dir())
        .collect()
}
