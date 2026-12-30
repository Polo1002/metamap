//! Copie de photos et de vidéos vers un autre dossier ou un autre disque, sans rien perdre :
//!
//! - la place libre est vérifiée avant de commencer ;
//! - chaque copie est relue sur le disque d'arrivée et comparée à l'original (SHA-256) ;
//! - les dates du fichier (création, modification) et ses étiquettes du Finder sont reprises ;
//! - aucun fichier n'est remplacé : un fichier identique déjà là est laissé tel quel, un autre fichier
//!   du même nom fait numéroter la copie (« IMG_1 2.JPG », avec « IMG_1 2.xmp »).
//!
//! Une copie s'écrit sous un nom caché, et ne prend son vrai nom qu'une fois vérifiée : une copie
//! interrompue ne laisse jamais une photo à moitié écrite. Les originaux ne sont jamais modifiés.

use crate::files::{self, AllowedRoots};
use crate::organize::rename_exclusive;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File, FileTimes, Metadata, OpenOptions};
use std::io::{self, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter, State};

const PROGRESS_EVENT: &str = "copy-progress";
const PROGRESS_INTERVAL: Duration = Duration::from_millis(120);
const BLOCK: usize = 1 << 20;
/// Les clés et cartes en FAT32 arrondissent les dates à deux secondes.
const DATE_TOLERANCE: Duration = Duration::from_secs(2);

/// Une seule copie à la fois.
static RUNNING: Mutex<()> = Mutex::new(());
static CANCELLED: AtomicBool = AtomicBool::new(false);

/// Pourquoi un fichier n'a pas été copié.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CopyProblem {
    /// Original absent ou illisible.
    Missing,
    /// Original modifié pendant sa copie.
    Changed,
    /// La relecture ne donne pas le même contenu : la copie a été effacée.
    Different,
    /// Fichier trop gros pour ce format de disque (4 Go en FAT32).
    TooLarge,
    /// Refusé par macOS ou par le disque d'arrivée.
    Refused,
}

/// Pourquoi la copie s'est arrêtée avant la fin.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stopped {
    Cancelled,
    /// Pas assez de place : rien n'a été copié si c'est vu avant de commencer.
    Full,
    /// Disque d'arrivée débranché.
    Missing,
}

#[derive(Debug, Serialize)]
pub struct CopyFailure {
    path: String,
    problem: CopyProblem,
    message: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyReport {
    /// Chemins des originaux copiés.
    copied: Vec<String>,
    /// Originaux dont une copie identique était déjà là.
    already: Vec<String>,
    /// Parmi eux, ceux dont la copie déjà là porte d'autres dates : elle n'est pas modifiée.
    other_dates: Vec<String>,
    /// Originaux copiés sans toutes leurs dates ou étiquettes : le disque d'arrivée les refuse.
    incomplete: Vec<String>,
    problems: Vec<CopyFailure>,
    stopped: Option<Stopped>,
    /// Place nécessaire et place libre, en octets, quand elle manque.
    needed: u64,
    available: u64,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    files: usize,
    total_files: usize,
    /// Une copie compte pour moitié à l'écriture, pour moitié à la relecture.
    bytes: u64,
    total_bytes: u64,
}

enum Failed {
    Stop(Stopped),
    File(CopyProblem, String),
}

fn reading(error: io::Error) -> Failed {
    Failed::File(CopyProblem::Missing, error.to_string())
}

fn writing(error: io::Error) -> Failed {
    match error.kind() {
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => Failed::Stop(Stopped::Full),
        ErrorKind::FileTooLarge => Failed::File(CopyProblem::TooLarge, error.to_string()),
        _ => Failed::File(CopyProblem::Refused, error.to_string()),
    }
}

// ---------------------------------------------------------------------------
// Ce que macOS garde à côté du contenu : dates, étiquettes, verrou
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
pub(crate) mod details {
    use std::ffi::{CStr, CString};
    use std::fs::{File, FileTimes, Metadata};
    use std::io;
    use std::os::darwin::fs::{FileTimesExt, MetadataExt};
    use std::os::fd::AsRawFd;
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;
    use std::time::SystemTime;

    /// Marques que macOS pose lui-même sur chaque fichier : elles ne disent rien de la photo, et
    /// rempliraient les disques exFAT de fichiers « ._ ».
    const SYSTEM_MARKS: &[&[u8]] = &[
        b"com.apple.provenance",
        b"com.apple.macl",
        b"com.apple.lastuseddate#PS",
    ];
    const LOCKED: u32 = libc::UF_IMMUTABLE;
    const KEPT_FLAGS: u32 = libc::UF_IMMUTABLE | libc::UF_HIDDEN;

    pub fn c_path(path: &Path) -> io::Result<CString> {
        CString::new(path.as_os_str().as_bytes()).map_err(io::Error::other)
    }

    /// Copie immédiate, sans place occupée ni donnée réécrite : même disque, au format APFS.
    pub fn clone(from: &Path, to: &Path) -> io::Result<()> {
        let (from, to) = (c_path(from)?, c_path(to)?);
        // SAFETY : deux chaînes C valides pendant l'appel.
        match unsafe { libc::clonefile(from.as_ptr(), to.as_ptr(), 0) } {
            0 => Ok(()),
            _ => Err(io::Error::last_os_error()),
        }
    }

    pub fn can_clone(dir: &Path) -> bool {
        stats(dir).is_some_and(|stats| {
            // SAFETY : `f_fstypename` est une chaîne C terminée par un zéro.
            unsafe { CStr::from_ptr(stats.f_fstypename.as_ptr()) }.to_bytes() == b"apfs"
        })
    }

    fn stats(dir: &Path) -> Option<libc::statfs> {
        let dir = c_path(dir).ok()?;
        let mut stats = std::mem::MaybeUninit::<libc::statfs>::uninit();
        // SAFETY : la structure est remplie quand l'appel réussit.
        unsafe {
            (libc::statfs(dir.as_ptr(), stats.as_mut_ptr()) == 0).then(|| stats.assume_init())
        }
    }

    /// Place libre et taille des blocs du disque. Le disque du Mac compte aussi la place que macOS
    /// libère à la demande, comme le Finder.
    pub fn room(dir: &Path) -> Option<(u64, u64)> {
        let stats = stats(dir)?;
        let block = u64::from(stats.f_bsize).max(1);
        let free = stats.f_bavail.saturating_mul(block);
        Some((free.max(purgeable(dir).unwrap_or(0)), block))
    }

    fn purgeable(dir: &Path) -> Option<u64> {
        use objc2_foundation::{
            NSArray, NSNumber, NSString, NSURL, NSURLVolumeAvailableCapacityForImportantUsageKey,
        };
        let url = NSURL::fileURLWithPath(&NSString::from_str(&dir.to_string_lossy()));
        // SAFETY : clé constante de Foundation, dont la valeur est un NSNumber.
        let key = unsafe { NSURLVolumeAvailableCapacityForImportantUsageKey };
        let values = url
            .resourceValuesForKeys_error(&NSArray::from_slice(&[key]))
            .ok()?;
        let value = values.objectForKey(key)?;
        u64::try_from(value.downcast_ref::<NSNumber>()?.longLongValue()).ok()
    }

    /// Le prochain accès lit et écrit le disque lui-même, pas la mémoire du Mac.
    pub fn skip_cache(file: &File) {
        // SAFETY : descripteur ouvert ; sans effet là où ce réglage n'existe pas.
        unsafe { libc::fcntl(file.as_raw_fd(), libc::F_NOCACHE, 1) };
    }

    /// Fait écrire le fichier sur le disque ; certains disques réseau ne connaissent que `fsync`.
    pub fn settle(file: &File) -> io::Result<()> {
        if file.sync_all().is_ok() {
            return Ok(());
        }
        // SAFETY : descripteur ouvert.
        match unsafe { libc::fsync(file.as_raw_fd()) } {
            0 => Ok(()),
            _ => Err(io::Error::last_os_error()),
        }
    }

    pub fn with_created(times: FileTimes, created: SystemTime) -> FileTimes {
        times.set_created(created)
    }

    pub fn flags(metadata: &Metadata) -> u32 {
        metadata.st_flags() & KEPT_FLAGS
    }

    fn set_flags(path: &Path, flags: u32) -> io::Result<()> {
        let path = c_path(path)?;
        // SAFETY : chaîne C valide pendant l'appel.
        match unsafe { libc::chflags(path.as_ptr(), flags) } {
            0 => Ok(()),
            _ => Err(io::Error::last_os_error()),
        }
    }

    /// Un fichier verrouillé ne peut être ni renommé ni effacé.
    pub fn unlock(path: &Path) {
        if std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.st_flags() & LOCKED != 0) {
            let _ = set_flags(path, 0);
        }
    }

    /// Remet le verrou et l'état caché de l'original.
    pub fn restore_flags(path: &Path, flags: u32) -> bool {
        flags == 0 || set_flags(path, flags).is_ok()
    }

    fn marks(path: &CStr) -> io::Result<Vec<CString>> {
        // SAFETY : la taille est demandée d'abord, puis la liste est écrite dans un tampon de cette taille.
        unsafe {
            let size = libc::listxattr(path.as_ptr(), std::ptr::null_mut(), 0, 0);
            if size < 0 {
                return Err(io::Error::last_os_error());
            }
            let mut names = vec![0u8; size as usize];
            let read = libc::listxattr(path.as_ptr(), names.as_mut_ptr().cast(), names.len(), 0);
            if read < 0 {
                return Err(io::Error::last_os_error());
            }
            names.truncate(read as usize);
            Ok(names
                .split(|byte| *byte == 0)
                .filter(|name| !name.is_empty() && !SYSTEM_MARKS.contains(name))
                .filter_map(|name| CString::new(name).ok())
                .collect())
        }
    }

    fn mark(path: &CStr, name: &CStr) -> io::Result<Vec<u8>> {
        // SAFETY : même principe que `marks`.
        unsafe {
            let null = std::ptr::null_mut();
            let size = libc::getxattr(path.as_ptr(), name.as_ptr(), null, 0, 0, 0);
            if size < 0 {
                return Err(io::Error::last_os_error());
            }
            let mut value = vec![0u8; size as usize];
            let buffer = value.as_mut_ptr().cast();
            let read = libc::getxattr(path.as_ptr(), name.as_ptr(), buffer, value.len(), 0, 0);
            if read < 0 {
                return Err(io::Error::last_os_error());
            }
            value.truncate(read as usize);
            Ok(value)
        }
    }

    /// Reprend étiquettes, commentaires et provenance du Finder. Vrai si tout y est.
    pub fn copy_marks(from: &Path, to: &Path) -> bool {
        let (Ok(from), Ok(to)) = (c_path(from), c_path(to)) else {
            return false;
        };
        // Un disque qui ne garde pas d'étiquettes n'en a aucune à perdre.
        let Ok(names) = marks(&from) else {
            return true;
        };
        names
            .iter()
            .all(|name| mark(&from, name).is_ok_and(|value| write_mark(&to, name, &value).is_ok()))
    }

    fn write_mark(path: &CStr, name: &CStr, value: &[u8]) -> io::Result<()> {
        // SAFETY : tampon et chaînes C valides pendant l'appel.
        let set = unsafe {
            let bytes = value.as_ptr().cast();
            libc::setxattr(path.as_ptr(), name.as_ptr(), bytes, value.len(), 0, 0)
        };
        match set {
            0 => Ok(()),
            _ => Err(io::Error::last_os_error()),
        }
    }

    /// Étiquettes d'un fichier : noms et valeurs. Aucune sur un disque qui n'en garde pas.
    pub fn all_marks(path: &Path) -> Vec<(String, Vec<u8>)> {
        let Ok(path) = c_path(path) else {
            return Vec::new();
        };
        marks(&path)
            .unwrap_or_default()
            .iter()
            .filter_map(|name| Some((name.to_str().ok()?.to_owned(), mark(&path, name).ok()?)))
            .collect()
    }

    pub fn copy_mark(from: &Path, to: &Path, name: &str) -> io::Result<()> {
        let name = CString::new(name).map_err(io::Error::other)?;
        write_mark(&c_path(to)?, &name, &mark(&c_path(from)?, &name)?)
    }

    pub fn remove_mark(path: &Path, name: &str) -> io::Result<()> {
        let (path, name) = (c_path(path)?, CString::new(name).map_err(io::Error::other)?);
        // SAFETY : chaînes C valides pendant l'appel.
        match unsafe { libc::removexattr(path.as_ptr(), name.as_ptr(), 0) } {
            0 => Ok(()),
            _ => Err(io::Error::last_os_error()),
        }
    }

    #[cfg(test)]
    pub fn set_mark(path: &Path, name: &str, value: &[u8]) -> io::Result<()> {
        let name = CString::new(name).map_err(io::Error::other)?;
        write_mark(&c_path(path)?, &name, value)
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) mod details {
    use std::fs::{File, FileTimes, Metadata};
    use std::io;
    use std::path::Path;
    use std::time::SystemTime;

    pub fn clone(_from: &Path, _to: &Path) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }
    pub fn can_clone(_dir: &Path) -> bool {
        false
    }
    pub fn room(_dir: &Path) -> Option<(u64, u64)> {
        None
    }
    pub fn skip_cache(_file: &File) {}
    pub fn settle(file: &File) -> io::Result<()> {
        file.sync_all()
    }
    pub fn with_created(times: FileTimes, _created: SystemTime) -> FileTimes {
        times
    }
    pub fn flags(_metadata: &Metadata) -> u32 {
        0
    }
    pub fn unlock(_path: &Path) {}
    pub fn restore_flags(_path: &Path, _flags: u32) -> bool {
        true
    }
    pub fn copy_marks(_from: &Path, _to: &Path) -> bool {
        true
    }
    pub fn all_marks(_path: &Path) -> Vec<(String, Vec<u8>)> {
        Vec::new()
    }
    pub fn copy_mark(_from: &Path, _to: &Path, _name: &str) -> io::Result<()> {
        Ok(())
    }
    pub fn remove_mark(_path: &Path, _name: &str) -> io::Result<()> {
        Ok(())
    }
}

fn close_to(wanted: io::Result<SystemTime>, found: io::Result<SystemTime>) -> bool {
    let Ok(wanted) = wanted else { return true };
    found.is_ok_and(|found| {
        let gap = wanted
            .duration_since(found)
            .or(found.duration_since(wanted));
        gap.is_ok_and(|gap| gap <= DATE_TOLERANCE)
    })
}

fn same_dates(original: &Metadata, copy: &Metadata) -> bool {
    close_to(original.modified(), copy.modified())
        && (cfg!(not(target_os = "macos")) || close_to(original.created(), copy.created()))
}

/// Donne au fichier `path` les dates de l'original. Vrai si le disque les a bien gardées.
pub fn keep_dates(path: &Path, original: &Metadata) -> bool {
    let Ok(modified) = original.modified() else {
        return false;
    };
    set_dates(path, modified, original.created().ok())
}

/// Date un fichier. Vrai si le disque a bien gardé les dates demandées.
pub fn set_dates(path: &Path, modified: SystemTime, created: Option<SystemTime>) -> bool {
    let times = FileTimes::new().set_modified(modified);
    let Ok(file) = OpenOptions::new().write(true).open(path) else {
        return false;
    };
    let with_creation = created.is_some_and(|created| {
        file.set_times(details::with_created(times, created))
            .is_ok()
    });
    if !with_creation {
        let _ = file.set_times(times);
    }
    drop(file);
    fs::metadata(path).is_ok_and(|kept| {
        close_to(Ok(modified), kept.modified())
            && (cfg!(not(target_os = "macos"))
                || created.is_none_or(|created| close_to(Ok(created), kept.created())))
    })
}

// ---------------------------------------------------------------------------
// Copie d'un fichier
// ---------------------------------------------------------------------------

const PARTIAL_START: &str = ".metamap-";
const PARTIAL_END: &str = ".partiel";

/// Copie en cours, sous un nom caché. Effacée si elle ne va pas au bout.
struct Partial(PathBuf);

impl Partial {
    fn new(destination: &Path, number: usize) -> Self {
        let id = std::process::id();
        Self(destination.join(format!("{PARTIAL_START}{id}-{number}{PARTIAL_END}")))
    }
}

impl Drop for Partial {
    fn drop(&mut self) {
        details::unlock(&self.0);
        let _ = fs::remove_file(&self.0);
    }
}

/// Retire les copies à moitié écrites d'une MetaMap arrêtée en pleine copie.
fn remove_leftovers(destination: &Path) {
    let own = format!("{PARTIAL_START}{}-", std::process::id());
    let is_leftover = |name: &str| {
        let numbers = name
            .strip_prefix(PARTIAL_START)
            .and_then(|rest| rest.strip_suffix(PARTIAL_END));
        !name.starts_with(&own)
            && numbers.is_some_and(|numbers| {
                numbers.split('-').count() == 2
                    && numbers
                        .chars()
                        .all(|letter| letter.is_ascii_digit() || letter == '-')
            })
    };
    for entry in fs::read_dir(destination).into_iter().flatten().flatten() {
        if entry.file_name().to_str().is_some_and(is_leftover) {
            details::unlock(&entry.path());
            let _ = fs::remove_file(entry.path());
        }
    }
}

type Hash = [u8; 32];

fn hash(path: &Path, advance: &mut dyn FnMut(u64)) -> Result<Hash, Failed> {
    let mut file = File::open(path).map_err(reading)?;
    details::skip_cache(&file);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; BLOCK];
    loop {
        if CANCELLED.load(Ordering::SeqCst) {
            return Err(Failed::Stop(Stopped::Cancelled));
        }
        let read = file.read(&mut buffer).map_err(reading)?;
        if read == 0 {
            return Ok(hasher.finalize().into());
        }
        hasher.update(&buffer[..read]);
        advance(read as u64);
    }
}

/// Écrit le contenu de `source` dans `partial`, et renvoie l'empreinte de ce qui a été lu.
fn write(source: &Path, partial: &Path, advance: &mut dyn FnMut(u64)) -> Result<Hash, Failed> {
    let mut input = File::open(source).map_err(reading)?;
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(partial)
        .map_err(writing)?;
    details::skip_cache(&output);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; BLOCK];
    loop {
        if CANCELLED.load(Ordering::SeqCst) {
            return Err(Failed::Stop(Stopped::Cancelled));
        }
        let read = input.read(&mut buffer).map_err(reading)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        output.write_all(&buffer[..read]).map_err(writing)?;
        advance(read as u64);
    }
    details::settle(&output).map_err(writing)?;
    Ok(hasher.finalize().into())
}

/// Copie `source` sous le nom `target`, qui doit être libre. Renvoie faux si le disque d'arrivée n'a
/// pas gardé toutes les dates ou étiquettes ; le contenu, lui, est toujours vérifié.
fn copy_one(
    source: &Path,
    target: &Path,
    partial: &Partial,
    clones: bool,
    advance: &mut dyn FnMut(u64),
) -> Result<bool, Failed> {
    let original = fs::metadata(source).map_err(reading)?;
    let partial = partial.0.as_path();
    if clones && details::clone(source, partial).is_ok() {
        // Même disque : la copie partage les données de l'original, il n'y a rien à relire.
        advance(original.len() * 2);
    } else {
        let read = write(source, partial, advance)?;
        let after = fs::metadata(source).map_err(reading)?;
        if after.len() != original.len() || after.modified().ok() != original.modified().ok() {
            let message = "l’original a changé pendant la copie".into();
            return Err(Failed::File(CopyProblem::Changed, message));
        }
        if hash(partial, advance)? != read {
            let message = "la copie relue ne correspond pas à l’original".into();
            return Err(Failed::File(CopyProblem::Different, message));
        }
    }
    details::unlock(partial);
    let marks = details::copy_marks(source, partial);
    let dates = keep_dates(partial, &original);
    rename_exclusive(partial, target).map_err(writing)?;
    let flags = details::restore_flags(target, details::flags(&original));
    Ok(marks && dates && flags)
}

// ---------------------------------------------------------------------------
// Noms : jamais d'écrasement, et les fichiers liés gardent le même nom
// ---------------------------------------------------------------------------

fn stem_of(name: &str) -> &str {
    match name.rsplit_once('.') {
        Some((stem, _)) if !stem.is_empty() => stem,
        _ => name,
    }
}

/// « IMG_1.JPG » devient « IMG_1 2.JPG », et son fichier lié « IMG_1.JPG.xmp », « IMG_1 2.JPG.xmp ».
/// `stem` : nom de la photo, sans extension.
fn numbered(name: &str, stem: &str, attempt: usize) -> String {
    if attempt == 1 {
        return name.to_string();
    }
    let kept = if name.starts_with(stem) {
        stem
    } else {
        stem_of(name)
    };
    format!("{kept} {attempt}{}", &name[kept.len()..])
}

enum Place {
    Free(PathBuf),
    /// Le même fichier est déjà là, avec les mêmes dates ou non.
    Same {
        dates: bool,
    },
}

struct Original {
    /// Chemin donné par l'interface.
    path: String,
    source: PathBuf,
    name: String,
    size: u64,
}

/// Où copier les fichiers d'un groupe : le premier numéro pour lequel chaque nom est libre, ou déjà
/// pris par le même fichier.
fn find_places(group: &[Original], destination: &Path) -> Result<Vec<Place>, Failed> {
    let stem = stem_of(&group[0].name);
    let mut known: Vec<Option<Hash>> = vec![None; group.len()];
    'attempts: for attempt in 1..10_000 {
        let mut places = Vec::with_capacity(group.len());
        for (index, original) in group.iter().enumerate() {
            let target = destination.join(numbered(&original.name, stem, attempt));
            match fs::symlink_metadata(&target) {
                Err(error) if error.kind() == ErrorKind::NotFound => {
                    places.push(Place::Free(target));
                }
                Err(error) => return Err(writing(error)),
                Ok(there) => {
                    if !there.is_file() || there.len() != original.size {
                        continue 'attempts;
                    }
                    let wanted = match known[index] {
                        Some(hash) => hash,
                        None => *known[index].insert(hash(&original.source, &mut |_| ())?),
                    };
                    if hash(&target, &mut |_| ())? != wanted {
                        continue 'attempts;
                    }
                    let dates =
                        fs::metadata(&original.source).is_ok_and(|from| same_dates(&from, &there));
                    places.push(Place::Same { dates });
                }
            }
        }
        return Ok(places);
    }
    let message = "impossible de trouver un nom libre".into();
    Err(Failed::File(CopyProblem::Refused, message))
}

// ---------------------------------------------------------------------------
// Copie de tous les fichiers
// ---------------------------------------------------------------------------

/// Fichier demandé par l'interface, et son chemin réel s'il se trouve dans un dossier ouvert.
type Requested = (String, Result<PathBuf, String>);

/// Copie les groupes (une photo et ses fichiers liés) l'un après l'autre.
fn run(
    groups: Vec<Vec<Requested>>,
    destination: &Path,
    volumes: &Path,
    clone_allowed: bool,
    mut progress: impl FnMut(Progress),
) -> io::Result<CopyReport> {
    let device = files::mounted_device(destination, volumes)?;
    remove_leftovers(destination);
    let mut report = CopyReport::default();
    let fail = |report: &mut CopyReport, path: &str, problem, message| {
        report.problems.push(CopyFailure {
            path: path.to_string(),
            problem,
            message,
        });
    };

    let mut ready: Vec<Vec<Original>> = Vec::with_capacity(groups.len());
    for group in groups {
        let mut originals = Vec::with_capacity(group.len());
        for (path, source) in group {
            let found = source.and_then(|source| {
                let metadata = fs::metadata(&source).map_err(|error| error.to_string())?;
                let name = source.file_name().map(|name| name.to_string_lossy());
                let name = name.ok_or("fichier sans nom")?.into_owned();
                Ok((source, name, metadata.len()))
            });
            match found {
                Ok((source, name, size)) => originals.push(Original {
                    path,
                    source,
                    name,
                    size,
                }),
                Err(message) => fail(&mut report, &path, CopyProblem::Missing, message),
            }
        }
        if !originals.is_empty() {
            ready.push(originals);
        }
    }

    // Place : une copie sur le même disque APFS n'en prend pas ; un fichier du même nom et de la même
    // taille est sans doute déjà là.
    let can_clone = clone_allowed && details::can_clone(destination);
    let clones = |original: &Original| {
        can_clone && files::mounted_device(&original.source, volumes).ok() == Some(device)
    };
    let (available, block) = details::room(destination).unwrap_or((u64::MAX, 1));
    let needed: u64 = ready
        .iter()
        .flatten()
        .filter(|original| !clones(original))
        .filter(|original| {
            !fs::symlink_metadata(destination.join(&original.name))
                .is_ok_and(|there| there.is_file() && there.len() == original.size)
        })
        .map(|original| original.size.div_ceil(block) * block)
        .sum();
    if needed > available {
        report.stopped = Some(Stopped::Full);
        report.needed = needed;
        report.available = available;
        return Ok(report);
    }

    let total_files = ready.iter().map(Vec::len).sum();
    let total_bytes = ready.iter().flatten().map(|original| original.size).sum();
    let mut state = Progress {
        files: 0,
        total_files,
        bytes: 0,
        total_bytes,
    };
    let mut last = Instant::now();
    progress(state);
    let mut number = 0;
    let mut planned = 0;

    'groups: for group in &ready {
        let places = match find_places(group, destination) {
            Ok(places) => places,
            Err(Failed::Stop(stopped)) => {
                report.stopped = Some(stopped);
                break;
            }
            Err(Failed::File(problem, message)) => {
                if files::mounted_device(destination, volumes).ok() != Some(device) {
                    report.stopped = Some(Stopped::Missing);
                    break;
                }
                for original in group {
                    fail(&mut report, &original.path, problem, message.clone());
                    planned += original.size;
                }
                state.files += group.len();
                state.bytes = planned;
                continue;
            }
        };
        for (original, place) in group.iter().zip(places) {
            let mut seen = 0;
            let result = match place {
                Place::Same { dates } => {
                    if !dates {
                        report.other_dates.push(original.path.clone());
                    }
                    Ok(None)
                }
                Place::Free(target) => {
                    number += 1;
                    let partial = Partial::new(destination, number);
                    let mut advance = |bytes: u64| {
                        seen += bytes;
                        if last.elapsed() >= PROGRESS_INTERVAL {
                            last = Instant::now();
                            progress(Progress {
                                bytes: planned + (seen / 2).min(original.size),
                                ..state
                            });
                        }
                    };
                    let clone = clones(original);
                    copy_one(&original.source, &target, &partial, clone, &mut advance).map(Some)
                }
            };
            match result {
                Ok(None) => report.already.push(original.path.clone()),
                Ok(Some(complete)) => {
                    report.copied.push(original.path.clone());
                    if !complete {
                        report.incomplete.push(original.path.clone());
                    }
                }
                Err(Failed::Stop(stopped)) => {
                    report.stopped = Some(stopped);
                    break 'groups;
                }
                Err(Failed::File(problem, message)) => {
                    // Disque parti : ce n'est pas ce fichier qui est en cause, et les suivants
                    // échoueraient aussi.
                    if files::mounted_device(destination, volumes).ok() != Some(device) {
                        report.stopped = Some(Stopped::Missing);
                        break 'groups;
                    }
                    fail(&mut report, &original.path, problem, message);
                }
            }
            planned += original.size;
            state.files += 1;
            state.bytes = planned;
        }
    }
    progress(state);
    Ok(report)
}

/// Copie des groupes de fichiers vers un dossier choisi par l'utilisateur. Dans un groupe, la photo
/// d'abord, puis ses fichiers liés : ils gardent le même nom.
#[tauri::command]
pub async fn copy_files(
    app: AppHandle,
    roots: State<'_, AllowedRoots>,
    groups: Vec<Vec<String>>,
    destination: String,
) -> Result<CopyReport, String> {
    let destination = PathBuf::from(destination);
    if !destination.is_dir() {
        return Err("Le dossier de destination est introuvable".into());
    }
    let resolve = |path: String| {
        let source = roots.check(&path);
        (path, source)
    };
    let groups: Vec<Vec<Requested>> = groups
        .into_iter()
        .map(|group| group.into_iter().map(resolve).collect())
        .collect();
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(_running) = RUNNING.try_lock() else {
            return Err("Une copie est déjà en cours".to_string());
        };
        CANCELLED.store(false, Ordering::SeqCst);
        run(
            groups,
            &destination,
            Path::new(files::VOLUMES),
            true,
            |progress| {
                let _ = app.emit(PROGRESS_EVENT, progress);
            },
        )
        .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn cancel_copy() {
    CANCELLED.store(true, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;

    /// Les essais partagent `CANCELLED` : un à la fois.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("metamap-copie-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("de")).unwrap();
        fs::create_dir_all(dir.join("vers")).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    fn day(days: u64) -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(days * 86_400 + 3_661)
    }

    /// Fichier créé et modifié à des dates anciennes.
    fn photo(path: &Path, contents: &[u8], created: u64, modified: u64) {
        fs::write(path, contents).unwrap();
        let file = OpenOptions::new().write(true).open(path).unwrap();
        file.set_times(details::with_created(
            FileTimes::new().set_modified(day(modified)),
            day(created),
        ))
        .unwrap();
    }

    fn copy(dir: &Path, groups: &[&[&str]], clone: bool) -> CopyReport {
        copy_to(dir, &dir.join("vers"), groups, clone)
    }

    fn copy_to(dir: &Path, to: &Path, groups: &[&[&str]], clone: bool) -> CopyReport {
        CANCELLED.store(false, Ordering::SeqCst);
        let request = |name: &&str| (name.to_string(), Ok(dir.join("de").join(name)));
        let groups = groups
            .iter()
            .map(|group| group.iter().map(request).collect())
            .collect();
        run(groups, to, Path::new(files::VOLUMES), clone, |_| ()).unwrap()
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[cfg(target_os = "macos")]
    fn set_mark(path: &Path, name: &std::ffi::CStr, value: &[u8]) {
        let path = details::c_path(path).unwrap();
        let bytes = value.as_ptr().cast();
        let set = unsafe { libc::setxattr(path.as_ptr(), name.as_ptr(), bytes, value.len(), 0, 0) };
        assert_eq!(set, 0, "{}", io::Error::last_os_error());
    }

    #[cfg(target_os = "macos")]
    fn get_mark(path: &Path, name: &std::ffi::CStr) -> Vec<u8> {
        let path = details::c_path(path).unwrap();
        let mut value = vec![0u8; 256];
        let buffer = value.as_mut_ptr().cast();
        let read =
            unsafe { libc::getxattr(path.as_ptr(), name.as_ptr(), buffer, value.len(), 0, 0) };
        assert!(read >= 0, "{}", io::Error::last_os_error());
        value.truncate(read as usize);
        value
    }

    /// Contenu, dates, étiquettes, verrou : tout est repris, par copie complète comme par copie
    /// immédiate, et l'original ne bouge pas.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_copy_keeps_dates_tags_and_lock() {
        let _guard = ONE_AT_A_TIME
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let tags = c"com.apple.metadata:_kMDItemUserTags";
        for clone in [false, true] {
            let dir = temp_dir(if clone { "clone" } else { "details" });
            let from = dir.join("de/IMG_1.JPG");
            let contents: Vec<u8> = (0..3_000_000u32).map(|index| (index % 251) as u8).collect();
            photo(&from, &contents, 15_000, 15_010);
            set_mark(&from, tags, b"Rouge");
            photo(&from, &contents, 15_000, 15_010);
            details::restore_flags(&from, libc::UF_IMMUTABLE);

            let report = copy(&dir, &[&["IMG_1.JPG"]], clone);
            assert_eq!(report.copied, ["IMG_1.JPG"], "{report:?}");
            assert!(report.incomplete.is_empty() && report.problems.is_empty());
            let to = dir.join("vers/IMG_1.JPG");
            assert_eq!(fs::read(&to).unwrap(), contents);
            for path in [&from, &to] {
                let metadata = fs::metadata(path).unwrap();
                assert_eq!(metadata.modified().unwrap(), day(15_010));
                assert_eq!(metadata.created().unwrap(), day(15_000));
                assert_eq!(details::flags(&metadata), libc::UF_IMMUTABLE);
                assert_eq!(get_mark(path, tags), b"Rouge");
                details::unlock(path);
            }
            assert_eq!(names(&dir.join("vers")), ["IMG_1.JPG"]);
            fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn nothing_is_replaced_and_linked_files_keep_the_same_name() {
        let _guard = ONE_AT_A_TIME
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let dir = temp_dir("noms");
        for (name, contents) in [
            ("IMG_1.JPG", "photo"),
            ("IMG_1.xmp", "retouche"),
            ("IMG_1.JPG.xmp", "autre retouche"),
        ] {
            photo(&dir.join("de").join(name), contents.as_bytes(), 1, 2);
        }
        // Une autre photo, de même taille, porte déjà ce nom.
        fs::write(dir.join("vers/IMG_1.JPG"), "autre").unwrap();
        let group: &[&[&str]] = &[&["IMG_1.JPG", "IMG_1.xmp", "IMG_1.JPG.xmp"]];
        let report = copy(&dir, group, true);
        assert_eq!(report.copied.len(), 3, "{report:?}");
        let expected = ["IMG_1 2.JPG", "IMG_1 2.JPG.xmp", "IMG_1 2.xmp", "IMG_1.JPG"];
        assert_eq!(names(&dir.join("vers")), expected);
        let read = |name: &str| fs::read_to_string(dir.join("vers").join(name)).unwrap();
        assert_eq!(read("IMG_1.JPG"), "autre");
        assert_eq!(read("IMG_1 2.JPG"), "photo");

        // Refaire la même copie ne crée pas de doublon.
        let again = copy(&dir, group, true);
        assert_eq!(
            (again.copied.len(), again.already.len()),
            (0, 3),
            "{again:?}"
        );
        assert!(again.other_dates.is_empty(), "{again:?}");
        assert_eq!(names(&dir.join("vers")), expected);

        // Une copie identique mais datée d'un autre jour est signalée, et laissée telle quelle.
        let copied = dir.join("vers/IMG_1 2.xmp");
        let file = fs::File::options().write(true).open(&copied).unwrap();
        file.set_modified(day(20)).unwrap();
        let again = copy(&dir, group, true);
        assert_eq!(again.other_dates.len(), 1, "{again:?}");
        assert!(again.other_dates[0].ends_with("IMG_1.xmp"), "{again:?}");
        assert_eq!(fs::metadata(&copied).unwrap().modified().unwrap(), day(20));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_missing_original_does_not_stop_the_others() {
        let _guard = ONE_AT_A_TIME
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let dir = temp_dir("absent");
        photo(&dir.join("de/b.jpg"), b"b", 1, 2);
        let report = copy(&dir, &[&["a.jpg"], &["b.jpg"]], true);
        assert_eq!(report.copied, ["b.jpg"]);
        assert_eq!(report.problems.len(), 1);
        assert_eq!(report.problems[0].problem, CopyProblem::Missing);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_stopped_copy_leaves_nothing_behind() {
        let _guard = ONE_AT_A_TIME
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let dir = temp_dir("arret");
        for name in ["a.jpg", "b.jpg"] {
            photo(&dir.join("de").join(name), &vec![7; 4 * BLOCK], 1, 2);
        }
        // Reste d'une autre MetaMap arrêtée net ; un fichier caché qui lui ressemble est laissé.
        fs::write(dir.join("vers/.metamap-1-4.partiel"), b"reste").unwrap();
        fs::write(dir.join("vers/.metamap-notes.partiel"), b"notes").unwrap();
        CANCELLED.store(false, Ordering::SeqCst);
        let request = |name: &str| vec![(name.to_string(), Ok(dir.join("de").join(name)))];
        let mut calls = 0;
        let report = run(
            vec![request("a.jpg"), request("b.jpg")],
            &dir.join("vers"),
            Path::new(files::VOLUMES),
            false,
            |_| {
                calls += 1;
                CANCELLED.store(true, Ordering::SeqCst);
            },
        )
        .unwrap();
        assert!(calls > 0);
        assert_eq!(report.stopped, Some(Stopped::Cancelled));
        assert!(report.copied.is_empty());
        assert_eq!(names(&dir.join("vers")), [".metamap-notes.partiel"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Essai sur un vrai disque : `METAMAP_VOLUME=/Volumes/Essai cargo test --lib autre_disque -- --ignored --nocapture`
    /// Avec `METAMAP_PETIT=1`, le disque est trop petit et rien ne doit y être écrit.
    #[test]
    #[ignore]
    fn autre_disque() {
        let _guard = ONE_AT_A_TIME
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let volume = PathBuf::from(std::env::var("METAMAP_VOLUME").expect("METAMAP_VOLUME"));
        let small = std::env::var("METAMAP_PETIT").is_ok();
        let dir = temp_dir("disque");
        let to = volume.join("Copies");
        fs::create_dir_all(&to).unwrap();
        let length = if small { 80 * BLOCK } else { 5 * BLOCK + 17 };
        let contents: Vec<u8> = (0..length).map(|index| (index % 253) as u8).collect();
        for name in ["Été à Nîmes.JPG", "IMG_2.JPG"] {
            let path = dir.join("de").join(name);
            photo(&path, &contents, 15_000, 15_010);
            #[cfg(target_os = "macos")]
            set_mark(&path, c"com.apple.metadata:_kMDItemUserTags", b"Rouge");
            photo(&path, &contents, 15_000, 15_010);
        }
        let groups: &[&[&str]] = &[&["Été à Nîmes.JPG"], &["IMG_2.JPG"]];
        let report = copy_to(&dir, &to, groups, true);
        println!("{report:?}");
        println!("{:?}", names(&to));
        if small {
            assert_eq!(report.stopped, Some(Stopped::Full));
            assert!(report.needed > report.available);
            assert!(names(&to).is_empty());
        } else {
            assert_eq!(report.copied.len(), 2);
            for name in ["Été à Nîmes.JPG", "IMG_2.JPG"] {
                let metadata = fs::metadata(to.join(name)).unwrap();
                println!(
                    "{name} : {:?} {:?}",
                    metadata.created(),
                    metadata.modified()
                );
                assert_eq!(fs::read(to.join(name)).unwrap(), contents);
                #[cfg(target_os = "macos")]
                assert_eq!(
                    get_mark(&to.join(name), c"com.apple.metadata:_kMDItemUserTags"),
                    b"Rouge"
                );
            }
            assert!(report.incomplete.is_empty());
            assert_eq!(copy_to(&dir, &to, groups, true).already.len(), 2);
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}
