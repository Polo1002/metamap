//! Rangement de photos et de vidéos en vrais dossiers, dans un dossier ouvert par l'utilisateur.
//!
//! L'interface décide où va chaque fichier et le montre avant ; ici, on déplace sans rien perdre :
//! - un déplacement ne remplace jamais un fichier existant, et aucun fichier n'est copié ni supprimé
//!   (seuls les dossiers laissés vides sont retirés) ;
//! - les fichiers liés (photo, fichier XMP, vidéo d'une Live Photo…) partent ensemble, ou restent ;
//! - un journal est écrit avant le premier déplacement : tout peut être remis en place, même après
//!   un redémarrage ou une coupure de courant.

use crate::files::{self, AllowedRoots};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const PROGRESS_EVENT: &str = "organize-progress";
const PROGRESS_INTERVAL: Duration = Duration::from_millis(120);
const JOURNAL_FORMAT: &str = "metamap-rangement";
const JOURNAL_VERSION: u32 = 1;
const JOURNAL_DIR: &str = "rangements";

/// Un seul rangement à la fois, et un seul arrêt demandé à la fois.
static RUNNING: Mutex<()> = Mutex::new(());
static CANCELLED: AtomicBool = AtomicBool::new(false);

// ---------------------------------------------------------------------------
// Contenu des dossiers : tous les noms, pour reconnaître ceux réservés aux photos
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderNames {
    /// Chemin relatif au dossier ouvert, vide pour lui-même.
    rel: String,
    files: Vec<String>,
    folders: Vec<String>,
    /// Faux si une partie du dossier n'a pas pu être lue : son contenu est alors inconnu.
    complete: bool,
}

/// Noms des fichiers et des sous-dossiers visibles d'un dossier. Un disque débranché à ce moment-là
/// fait paniquer la bibliothèque standard (voir `files::list_folder`) : le dossier est « incomplet ».
fn names_in(dir: &Path) -> (Vec<String>, Vec<(String, PathBuf)>, bool) {
    std::panic::catch_unwind(|| {
        let (mut files, mut folders, mut complete) = (Vec::new(), Vec::new(), true);
        let Ok(entries) = fs::read_dir(dir) else {
            return (files, folders, false);
        };
        for entry in entries {
            let Ok(entry) = entry else {
                complete = false;
                break;
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => folders.push((name, entry.path())),
                // Un lien symbolique compte comme un fichier inconnu : il n'est jamais suivi.
                Ok(_) => files.push(name),
                Err(_) => complete = false,
            }
        }
        files.sort();
        folders.sort();
        (files, folders, complete)
    })
    .unwrap_or_default()
}

fn list_names(root: &Path) -> Vec<FolderNames> {
    let mut out = Vec::new();
    let mut waiting = vec![(String::new(), root.to_path_buf())];
    while let Some((rel, dir)) = waiting.pop() {
        let (files, folders, complete) = names_in(&dir);
        for (name, path) in &folders {
            if !files::skips_folder(path) {
                waiting.push((join_rel(&rel, name), path.clone()));
            }
        }
        out.push(FolderNames {
            rel,
            files,
            folders: folders.into_iter().map(|(name, _)| name).collect(),
            complete,
        });
    }
    out.sort_by(|a, b| a.rel.cmp(&b.rel));
    out
}

#[derive(Debug, Serialize)]
pub struct Listing {
    folders: Vec<FolderNames>,
    /// Dossiers voisins du « DCIM » où se trouve le dossier, vide s'il n'y en a pas : ils disent si
    /// c'est une carte d'appareil photo.
    beside: Vec<String>,
}

fn beside_dcim(root: &Path) -> Vec<String> {
    root.ancestors()
        .find(|dir| {
            dir.file_name()
                .is_some_and(|name| name.eq_ignore_ascii_case("dcim"))
        })
        .and_then(Path::parent)
        .map(|card| names_in(card).1.into_iter().map(|(name, _)| name).collect())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn list_folder_names(
    roots: State<'_, AllowedRoots>,
    root: String,
) -> Result<Listing, String> {
    let root = roots.check(&root)?;
    tauri::async_runtime::spawn_blocking(move || Listing {
        folders: list_names(&root),
        beside: beside_dcim(&root),
    })
    .await
    .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// Noms : un même nom accentué peut s'écrire de deux façons
// ---------------------------------------------------------------------------

fn join_rel(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.to_string()
    } else {
        format!("{dir}/{name}")
    }
}

fn split_rel(rel: &str) -> (&str, &str) {
    rel.rsplit_once('/').unwrap_or(("", rel))
}

/// « é » est tantôt un caractère, tantôt « e » suivi d'un accent. Les disques du Mac acceptent les
/// deux ; un NAS peut n'en reconnaître qu'un, et répondre que le dossier n'existe pas.
#[cfg(target_os = "macos")]
fn composed(name: &str) -> String {
    objc2_foundation::NSString::from_str(name)
        .precomposedStringWithCanonicalMapping()
        .to_string()
}

#[cfg(not(target_os = "macos"))]
fn composed(name: &str) -> String {
    name.to_string()
}

#[cfg(target_os = "macos")]
fn decomposed(name: &str) -> String {
    objc2_foundation::NSString::from_str(name)
        .decomposedStringWithCanonicalMapping()
        .to_string()
}

#[cfg(not(target_os = "macos"))]
fn decomposed(name: &str) -> String {
    name.to_string()
}

/// Agit sur un fichier ou un dossier existant. Les cartes et clés USB (FAT32, exFAT) listent les
/// noms accentués sous une forme, mais n'acceptent parfois que l'autre pour renommer un fichier ou
/// retirer un dossier : « introuvable » est donc réessayé avec les autres écritures du même nom.
fn with_spellings(path: &Path, act: impl Fn(&Path) -> io::Result<()>) -> io::Result<()> {
    let first = act(path);
    let missing = |result: &io::Result<()>| {
        result
            .as_ref()
            .is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
    };
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return first;
    };
    if name.is_ascii() || !missing(&first) || fs::symlink_metadata(path).is_err() {
        return first;
    }
    for other in [composed(name), decomposed(name)] {
        if other != name {
            let result = act(&path.with_file_name(other));
            if !missing(&result) {
                return result;
            }
        }
    }
    first
}

fn folded(name: &str) -> String {
    composed(name).to_lowercase()
}

/// Chemin relatif sans remontée ni élément caché.
fn is_safe_rel(rel: &str) -> bool {
    !rel.is_empty()
        && Path::new(rel).components().all(|component| {
            matches!(component, Component::Normal(name) if {
                let name = name.to_string_lossy();
                !name.starts_with('.') && !name.contains(['\\', '\0'])
            })
        })
}

// ---------------------------------------------------------------------------
// Déplacements
// ---------------------------------------------------------------------------

/// Déplacement demandé par l'interface ; taille et date connues pour les photos et les vidéos.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Move {
    from: String,
    to: String,
    size: Option<u64>,
    modified: Option<f64>,
}

/// Déplacement noté dans le journal : la taille et la date permettent de reconnaître le fichier.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Step {
    from: String,
    to: String,
    size: u64,
    modified: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MoveProblem {
    /// Fichier absent.
    Missing,
    /// Fichier modifié ou remplacé depuis sa lecture.
    Changed,
    /// Un autre fichier porte déjà ce nom à l'arrivée.
    Exists,
    /// Refusé par macOS : disque en lecture seule, fichier verrouillé, droits insuffisants.
    Refused,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    path: String,
    problem: MoveProblem,
    message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stopped {
    Cancelled,
    /// Disque débranché.
    Missing,
}

#[derive(Debug, Serialize)]
pub struct Moved {
    from: String,
    /// Chemin réel à l'arrivée, tel que le disque l'écrit.
    to: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    /// Journal, pour tout remettre en place ; absent si rien n'a bougé.
    id: Option<String>,
    moved: Vec<Moved>,
    problems: Vec<Failure>,
    stopped: Option<Stopped>,
}

type Failed = (MoveProblem, String);

struct GroupFailure {
    /// Fichier qui n'a pas pu être déplacé, et pourquoi.
    path: String,
    error: Failed,
    /// Fichiers du groupe qui n'ont pas pu revenir à leur place.
    stuck: Vec<Step>,
}

fn failed(error: &io::Error) -> Failed {
    let problem = match error.kind() {
        io::ErrorKind::NotFound => MoveProblem::Missing,
        io::ErrorKind::AlreadyExists => MoveProblem::Exists,
        _ => MoveProblem::Refused,
    };
    (problem, error.to_string())
}

/// Renomme sans jamais remplacer : c'est macOS qui refuse si le nom est pris, sans délai possible
/// entre la vérification et le déplacement.
pub(crate) fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    with_spellings(from, |from| rename_once(from, to))
}

#[cfg(target_os = "macos")]
fn rename_once(from: &Path, to: &Path) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c_path = |path: &Path| CString::new(path.as_os_str().as_bytes()).map_err(io::Error::other);
    let (source, target) = (c_path(from)?, c_path(to)?);
    // SAFETY : deux chaînes C valides pendant l'appel.
    if unsafe { libc::renamex_np(source.as_ptr(), target.as_ptr(), libc::RENAME_EXCL) } == 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    match error.raw_os_error() {
        // Certains disques (exFAT, réseau) ne connaissent pas cette protection.
        Some(libc::ENOTSUP | libc::EINVAL) => rename_after_check(from, to),
        _ => Err(error),
    }
}

#[cfg(not(target_os = "macos"))]
fn rename_once(from: &Path, to: &Path) -> io::Result<()> {
    rename_after_check(from, to)
}

fn rename_after_check(from: &Path, to: &Path) -> io::Result<()> {
    match fs::symlink_metadata(to) {
        Ok(_) => Err(io::Error::from(io::ErrorKind::AlreadyExists)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => fs::rename(from, to),
        Err(error) => Err(error),
    }
}

/// Les cartes et clés USB en FAT32 notent l'heure locale : après un changement d'heure ou de fuseau,
/// un fichier intact semble modifié d'un nombre rond de quarts d'heure.
fn is_clock_shift(a: f64, b: f64) -> bool {
    const QUARTER: f64 = 15.0 * 60_000.0;
    let gap = (a - b).abs();
    gap <= 26.0 * 3_600_000.0 && gap % QUARTER == 0.0
}

/// Le fichier n'est-il plus là ? Une autre erreur (accès refusé, disque en panne) ne le dit pas.
fn is_absent(path: &Path) -> bool {
    fs::symlink_metadata(path).is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
}

/// Dossiers de ces chemins, et tous ceux qui les contiennent.
fn folders_of<'p>(paths: impl Iterator<Item = &'p String>) -> BTreeSet<String> {
    let mut dirs = BTreeSet::new();
    for path in paths {
        let mut dir = split_rel(path).0;
        while !dir.is_empty() && dirs.insert(dir.to_string()) {
            dir = split_rel(dir).0;
        }
    }
    dirs
}

struct Mover<'a> {
    root: &'a Path,
    /// Retour en arrière : les dossiers retrouvent leur nom exact, et une date décalée d'un
    /// changement d'heure est acceptée.
    undoing: bool,
    /// Dossiers d'arrivée déjà trouvés ou créés : nom demandé → chemin et nom réels.
    targets: HashMap<String, (PathBuf, String)>,
    /// Dossiers de départ vérifiés : bien dans le dossier ouvert, sans lien symbolique.
    sources: HashMap<String, bool>,
    created: Vec<String>,
}

impl<'a> Mover<'a> {
    fn new(root: &'a Path, undoing: bool) -> Self {
        Self {
            root,
            undoing,
            targets: HashMap::from([(String::new(), (root.to_path_buf(), String::new()))]),
            sources: HashMap::new(),
            created: Vec::new(),
        }
    }

    /// Dossier d'arrivée, créé s'il manque. Le nom est toujours relu sur le disque.
    fn target(&mut self, rel: &str) -> Result<(PathBuf, String), Failed> {
        if let Some(known) = self.targets.get(rel) {
            return Ok(known.clone());
        }
        let (parent, name) = split_rel(rel);
        let (parent_path, parent_rel) = self.target(parent)?;
        let found = match find_folder(&parent_path, name)? {
            Some(actual) if actual == name || !self.undoing => actual,
            // Au retour, « DCIM » et « dcim » sont deux dossiers si le disque les distingue ; sinon,
            // il refuse de créer le second, et celui qui existe est le bon.
            variant => match (fs::create_dir(parent_path.join(name)), variant) {
                (Ok(()), _) => {
                    let actual =
                        find_folder(&parent_path, name)?.unwrap_or_else(|| name.to_string());
                    self.created.push(join_rel(&parent_rel, &actual));
                    actual
                }
                (Err(error), Some(variant)) if error.kind() == io::ErrorKind::AlreadyExists => {
                    variant
                }
                (Err(error), _) => return Err(failed(&error)),
            },
        };
        let target = (parent_path.join(&found), join_rel(&parent_rel, &found));
        self.targets.insert(rel.to_string(), target.clone());
        Ok(target)
    }

    fn source_is_inside(&mut self, dir: &str) -> bool {
        if let Some(known) = self.sources.get(dir) {
            return *known;
        }
        let path = self.root.join(dir);
        let inside = fs::canonicalize(&path).is_ok_and(|real| {
            real.starts_with(self.root)
                && path
                    .ancestors()
                    .take_while(|step| *step != self.root)
                    .all(|step| fs::symlink_metadata(step).is_ok_and(|kind| kind.is_dir()))
        });
        self.sources.insert(dir.to_string(), inside);
        inside
    }

    /// Le fichier est-il toujours celui qui a été lu ? Renvoie sa taille et sa date.
    fn check(
        &mut self,
        rel: &str,
        size: Option<u64>,
        modified: Option<f64>,
    ) -> Result<(u64, f64), Failed> {
        if !is_safe_rel(rel) || !self.source_is_inside(split_rel(rel).0) {
            return Err((MoveProblem::Refused, "fichier situé hors du dossier".into()));
        }
        let metadata = fs::symlink_metadata(self.root.join(rel)).map_err(|error| failed(&error))?;
        let actual = (metadata.len(), files::modified_ms(&metadata));
        let unchanged = metadata.is_file()
            && size.is_none_or(|size| size == actual.0)
            && modified.is_none_or(|modified| {
                modified == actual.1 || (self.undoing && is_clock_shift(modified, actual.1))
            });
        if unchanged {
            Ok(actual)
        } else {
            Err((
                MoveProblem::Changed,
                "le fichier a changé depuis sa lecture".into(),
            ))
        }
    }

    /// Déplace des fichiers liés : tous, ou aucun.
    fn group(&mut self, steps: &[Step]) -> Result<Vec<Step>, GroupFailure> {
        let mut done: Vec<Step> = Vec::with_capacity(steps.len());
        for step in steps {
            match self.one(step) {
                Ok(moved) => done.push(moved),
                Err(error) => {
                    // Retour des premiers à leur place, qui vient d'être libérée. S'il échoue (disque
                    // parti), le journal doit garder la trace de ceux qui sont restés à l'arrivée.
                    done.retain(|moved| {
                        rename_exclusive(&self.root.join(&moved.to), &self.root.join(&moved.from))
                            .is_err()
                    });
                    return Err(GroupFailure {
                        path: step.from.clone(),
                        error,
                        stuck: done,
                    });
                }
            }
        }
        Ok(done)
    }

    fn one(&mut self, step: &Step) -> Result<Step, Failed> {
        if !is_safe_rel(&step.to) {
            return Err((MoveProblem::Refused, "destination refusée".into()));
        }
        self.check(&step.from, Some(step.size), Some(step.modified))?;
        let (dir, name) = split_rel(&step.to);
        let (path, rel) = self.target(dir)?;
        rename_exclusive(&self.root.join(&step.from), &path.join(name))
            .map_err(|error| failed(&error))?;
        Ok(Step {
            to: join_rel(&rel, name),
            ..step.clone()
        })
    }

    /// Retire les dossiers créés restés vides, du plus profond au plus haut. `remove_dir` refuse un
    /// dossier qui contient quoi que ce soit.
    fn remove_empty(root: &Path, created: &[String]) {
        let mut dirs: Vec<&String> = created.iter().collect();
        dirs.sort_by_key(|dir| std::cmp::Reverse(dir.matches('/').count()));
        for dir in dirs {
            let _ = with_spellings(&root.join(dir), |path| fs::remove_dir(path));
        }
    }

    /// Retire les dossiers de départ que le rangement a vidés, et ceux qui ne contenaient qu'eux.
    /// Le retour en arrière les recrée.
    fn remove_emptied(root: &Path, moved: &[Vec<Step>]) {
        let dirs = folders_of(moved.iter().flatten().map(|step| &step.from));
        Self::remove_empty(root, &dirs.into_iter().collect::<Vec<_>>());
    }
}

/// Retrouve le nom réel des dossiers, sans rien créer ; chacun n'est cherché qu'une fois.
struct Locator<'a> {
    root: &'a Path,
    known: HashMap<String, Option<String>>,
}

impl<'a> Locator<'a> {
    fn new(root: &'a Path) -> Self {
        Self {
            root,
            known: HashMap::from([(String::new(), Some(String::new()))]),
        }
    }

    /// `None` : le dossier n'existe pas.
    fn find(&mut self, rel: &str) -> Result<Option<String>, Failed> {
        if let Some(found) = self.known.get(rel) {
            return Ok(found.clone());
        }
        let (parent, name) = split_rel(rel);
        let found = match self.find(parent)? {
            Some(parent) => find_folder(&self.root.join(&parent), name)?
                .map(|actual| join_rel(&parent, &actual)),
            None => None,
        };
        self.known.insert(rel.to_string(), found.clone());
        Ok(found)
    }

    fn real_name(&mut self, rel: &str) -> String {
        self.find(rel)
            .ok()
            .flatten()
            .unwrap_or_else(|| rel.to_string())
    }

    /// Dossiers d'arrivée qui n'existent pas encore : le rangement va les créer.
    fn missing_targets(&mut self, groups: &[Vec<Step>]) -> Vec<String> {
        folders_of(groups.iter().flatten().map(|step| &step.to))
            .into_iter()
            .filter(|dir| is_safe_rel(dir) && matches!(self.find(dir), Ok(None)))
            .collect()
    }
}

/// Nom réel du sous-dossier `name`, à la casse et à l'écriture des accents près.
fn find_folder(parent: &Path, name: &str) -> Result<Option<String>, Failed> {
    let (files, folders, complete) = names_in(parent);
    if !complete {
        return Err((MoveProblem::Refused, "dossier d’arrivée illisible".into()));
    }
    let wanted = folded(name);
    if files.iter().any(|file| folded(file) == wanted) {
        return Err((MoveProblem::Exists, format!("« {name} » est un fichier")));
    }
    let same: Vec<String> = folders
        .into_iter()
        .map(|(folder, _)| folder)
        .filter(|folder| folded(folder) == wanted)
        .collect();
    Ok(same
        .iter()
        .find(|folder| *folder == name)
        .or(same.first())
        .cloned())
}

struct Report {
    moved: Vec<Vec<Step>>,
    left: Vec<Vec<Step>>,
    problems: Vec<Failure>,
    created: Vec<String>,
    stopped: Option<Stopped>,
}

/// Déplace les groupes l'un après l'autre ; `progress` reçoit le nombre de fichiers traités.
fn run(
    root: &Path,
    volumes: &Path,
    groups: Vec<Vec<Step>>,
    undoing: bool,
    mut progress: impl FnMut(usize),
) -> io::Result<Report> {
    let device = files::mounted_device(root, volumes)?;
    let mut mover = Mover::new(root, undoing);
    let mut report = Report {
        moved: Vec::new(),
        left: Vec::new(),
        problems: Vec::new(),
        created: Vec::new(),
        stopped: None,
    };
    let mut seen = 0;
    for steps in groups {
        if report.stopped.is_none() && CANCELLED.load(Ordering::SeqCst) {
            report.stopped = Some(Stopped::Cancelled);
        }
        if report.stopped.is_some() {
            report.left.push(steps);
            continue;
        }
        seen += steps.len();
        match mover.group(&steps) {
            Ok(done) => report.moved.push(done),
            Err(GroupFailure {
                path,
                error: (problem, message),
                stuck,
            }) => {
                if !stuck.is_empty() {
                    report.moved.push(stuck);
                }
                // Disque parti : inutile d'essayer les suivants, et rien ne dit que ce fichier a changé.
                if files::mounted_device(root, volumes).ok() == Some(device) {
                    report.problems.push(Failure {
                        path,
                        problem,
                        message,
                    });
                } else {
                    report.stopped = Some(Stopped::Missing);
                }
                report.left.push(steps);
            }
        }
        progress(seen);
    }
    report.created = mover.created;
    Ok(report)
}

// ---------------------------------------------------------------------------
// Journal
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, Deserialize)]
struct Journal {
    format: String,
    version: u32,
    id: String,
    /// Date du rangement (millisecondes depuis 1970).
    date: u64,
    root: String,
    /// Dossier rangé, tel que l'interface l'affiche.
    label: String,
    /// Faux tant que le rangement n'est pas allé au bout : certains fichiers n'ont pas bougé.
    finished: bool,
    /// Dossiers créés par le rangement (ou à créer, tant qu'il n'est pas allé au bout).
    created: Vec<String>,
    /// Fichiers rangés, qui peuvent être remis en place.
    groups: Vec<Vec<Step>>,
    /// Fichiers remis en place que la bibliothèque n'a pas encore suivis.
    #[serde(default)]
    returned: Vec<Step>,
    /// La bibliothèque (favoris, albums…) connaît-elle les nouveaux chemins ? Sinon, l'application
    /// s'est arrêtée juste avant : `pending` les lui redonne au lancement suivant.
    #[serde(default)]
    followed: bool,
}

impl Journal {
    /// Un rangement interrompu porte les noms demandés : les remplace par ceux relus sur le disque.
    fn use_real_names(&mut self, root: &Path) {
        if self.finished {
            return;
        }
        let mut locator = Locator::new(root);
        for step in self.groups.iter_mut().flatten() {
            let (dir, name) = split_rel(&step.to);
            step.to = join_rel(&locator.real_name(dir), name);
        }
        for dir in &mut self.created {
            *dir = locator.real_name(dir);
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    id: String,
    date: u64,
    root: String,
    label: String,
    files: usize,
    finished: bool,
}

fn journal_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(JOURNAL_DIR))
        .map_err(|error| error.to_string())
}

/// L'identifiant vient de l'interface : seulement des chiffres, pour rester dans le dossier.
fn journal_path(dir: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("Rangement inconnu".into());
    }
    Ok(dir.join(format!("{id}.json")))
}

fn save_journal(dir: &Path, journal: &Journal) -> Result<(), String> {
    let write = || -> io::Result<()> {
        fs::create_dir_all(dir)?;
        let path = dir.join(format!("{}.json", journal.id));
        crate::library::write_atomically(&path, &serde_json::to_vec(journal)?)?;
        // Le nom du fichier aussi doit être sur le disque avant le premier déplacement : sans lui, une
        // coupure de courant ferait perdre le journal.
        let _ = fs::File::open(dir).and_then(|folder| folder.sync_all());
        Ok(())
    };
    write().map_err(|error| format!("Le journal du rangement n’a pas pu être écrit : {error}"))
}

fn load_journal(path: &Path) -> Result<Journal, String> {
    let journal: Journal = fs::read(path)
        .map_err(|error| error.to_string())
        .and_then(|bytes| serde_json::from_slice(&bytes).map_err(|error| error.to_string()))?;
    if journal.format != JOURNAL_FORMAT || journal.version > JOURNAL_VERSION {
        return Err("Journal fait par une autre version de MetaMap".into());
    }
    Ok(journal)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as u64)
}

fn flat(groups: Vec<Vec<Step>>) -> Vec<Moved> {
    groups
        .into_iter()
        .flatten()
        .map(|step| Moved {
            from: step.from,
            to: step.to,
        })
        .collect()
}

fn organize(
    dir: &Path,
    root: &Path,
    volumes: &Path,
    label: String,
    groups: Vec<Vec<Move>>,
    progress: impl FnMut(usize),
) -> Result<Outcome, String> {
    // Taille et date de chaque fichier, notées avant que quoi que ce soit ne bouge.
    let mut problems = Vec::new();
    let mut ready: Vec<Vec<Step>> = Vec::with_capacity(groups.len());
    let mut checker = Mover::new(root, false);
    for group in groups {
        let mut steps = Vec::with_capacity(group.len());
        for entry in &group {
            match checker.check(&entry.from, entry.size, entry.modified) {
                Ok((size, modified)) => steps.push(Step {
                    from: entry.from.clone(),
                    to: entry.to.clone(),
                    size,
                    modified,
                }),
                Err((problem, message)) => {
                    problems.push(Failure {
                        path: entry.from.clone(),
                        problem,
                        message,
                    });
                    break;
                }
            }
        }
        if steps.len() == group.len() && !steps.is_empty() {
            ready.push(steps);
        }
    }
    if ready.is_empty() {
        return Ok(Outcome {
            problems,
            ..Outcome::default()
        });
    }

    let date = now_ms();
    let mut journal = Journal {
        format: JOURNAL_FORMAT.into(),
        version: JOURNAL_VERSION,
        id: date.to_string(),
        date,
        root: root.to_string_lossy().into_owned(),
        label,
        finished: false,
        created: Locator::new(root).missing_targets(&ready),
        groups: ready.clone(),
        returned: Vec::new(),
        followed: false,
    };
    save_journal(dir, &journal)?;
    let forget = || fs::remove_file(dir.join(format!("{date}.json")));
    let report = run(root, volumes, ready, false, progress).map_err(|error| {
        // Le disque est parti avant le premier déplacement.
        let _ = forget();
        error.to_string()
    })?;
    problems.extend(report.problems);
    // Disque parti en route : le journal d'origine reste tel quel, il couvre aussi le groupe
    // interrompu, dont on ne sait pas s'il a bougé.
    if report.stopped != Some(Stopped::Missing) {
        if report.moved.is_empty() {
            Mover::remove_empty(root, &report.created);
            let _ = forget();
            return Ok(Outcome {
                problems,
                stopped: report.stopped,
                ..Outcome::default()
            });
        }
        journal.finished = true;
        journal.created = report.created;
        journal.groups = report.moved.clone();
        Mover::remove_emptied(root, &report.moved);
        // Les fichiers ont bougé : un échec ici ne doit pas faire croire le contraire. Le journal
        // d'avant le départ suffit à tout remettre en place.
        if let Err(error) = save_journal(dir, &journal) {
            eprintln!("{error}");
        }
    }
    Ok(Outcome {
        id: Some(journal.id),
        moved: flat(report.moved),
        problems,
        stopped: report.stopped,
    })
}

fn reversed(step: &Step) -> Step {
    Step {
        from: step.to.clone(),
        to: step.from.clone(),
        ..step.clone()
    }
}

/// Endroits d'où des rangements plus récents ont fait partir des fichiers.
fn left_later(dir: &Path, journal: &Journal) -> HashSet<String> {
    journals(dir)
        .into_iter()
        .filter(|other| other.date > journal.date)
        .flat_map(|other| {
            let root = PathBuf::from(other.root);
            other
                .groups
                .into_iter()
                .flatten()
                .map(move |step| folded(&root.join(step.from).to_string_lossy()))
        })
        .collect()
}

/// Remet les fichiers à leur place d'origine. Ceux qui ont été modifiés, déplacés ou supprimés
/// depuis sont laissés tels quels et signalés.
fn undo(
    dir: &Path,
    root: &Path,
    volumes: &Path,
    mut journal: Journal,
    progress: impl FnMut(usize),
) -> Result<Outcome, String> {
    let device = files::mounted_device(root, volumes).map_err(|error| error.to_string())?;
    journal.use_real_names(root);
    let mut checker = Mover::new(root, true);
    let mut problems = Vec::new();
    let mut groups = Vec::with_capacity(journal.groups.len());
    let mut absent = Vec::new();
    for steps in journal.groups.iter().rev() {
        let mut back = Vec::with_capacity(steps.len());
        for step in steps {
            // Rangement interrompu : ce fichier n'était pas encore parti, ou il est déjà revenu.
            if checker
                .check(&step.from, Some(step.size), Some(step.modified))
                .is_ok()
            {
                continue;
            }
            if is_absent(&root.join(&step.to)) {
                absent.push(reversed(step));
            } else {
                back.push(reversed(step));
            }
        }
        if !back.is_empty() {
            groups.push(back);
        }
    }
    // Sur un disque débranché, tout semble absent.
    if files::mounted_device(root, volumes).ok() != Some(device) {
        return Err("le disque n’est plus branché".into());
    }
    // Un fichier supprimé ou déplacé par l'utilisateur ne retient pas ceux qui l'accompagnaient, et
    // sort du journal. Mais s'il est parti dans un rangement plus récent, il pourra encore revenir
    // une fois celui-ci annulé.
    let mut left: Vec<Vec<Step>> = Vec::new();
    if !absent.is_empty() {
        let later = left_later(dir, &journal);
        for step in absent {
            problems.push(Failure {
                path: step.from.clone(),
                problem: MoveProblem::Missing,
                message: "le fichier n’est plus là où il avait été rangé".into(),
            });
            if later.contains(&folded(&root.join(&step.from).to_string_lossy())) {
                left.push(vec![step]);
            }
        }
    }

    // Si l'application s'arrête en route, la bibliothèque retrouvera les fichiers au lancement.
    journal.followed = false;
    let _ = save_journal(dir, &journal);
    let report = run(root, volumes, groups, true, progress).map_err(|error| error.to_string())?;
    problems.extend(report.problems);
    Mover::remove_empty(root, &journal.created);

    left.extend(report.left);
    journal.groups = left
        .iter()
        .rev()
        .map(|steps| steps.iter().map(reversed).collect())
        .collect();
    journal
        .returned
        .extend(report.moved.iter().flatten().map(reversed));
    let done = journal.groups.is_empty() && journal.returned.is_empty();
    if done {
        let _ = fs::remove_file(journal_path(dir, &journal.id)?);
    } else if let Err(error) = save_journal(dir, &journal) {
        // Les fichiers sont revenus ; le journal d'avant reste, et saura les reconnaître.
        eprintln!("{error}");
    }
    Ok(Outcome {
        id: (!done).then_some(journal.id),
        moved: flat(report.moved),
        problems,
        stopped: report.stopped,
    })
}

/// La bibliothèque a suivi les fichiers : le journal ne sert plus qu'à les remettre en place, ou à
/// rien s'ils sont tous revenus.
fn settle(dir: &Path, id: &str) -> Result<(), String> {
    let path = journal_path(dir, id)?;
    if is_absent(&path) {
        return Ok(());
    }
    let mut journal = load_journal(&path)?;
    if journal.groups.is_empty() {
        return fs::remove_file(path).map_err(|error| error.to_string());
    }
    journal.returned.clear();
    journal.followed = true;
    save_journal(dir, &journal)
}

#[derive(Debug, Serialize)]
pub struct Unfollowed {
    id: String,
    root: String,
    label: String,
    moved: Vec<Moved>,
}

#[derive(Debug, Default, Serialize)]
pub struct Pending {
    /// Déplacements à faire suivre par la bibliothèque.
    ready: Vec<Unfollowed>,
    /// Rangements dont le disque n'est pas branché : on ne sait pas encore où sont leurs fichiers.
    waiting: usize,
}

/// Fichiers déplacés sans que la bibliothèque l'ait appris (application quittée, disque débranché).
/// Leur place est relue sur le disque : peu importe où le rangement ou le retour s'est arrêté.
fn pending(dir: &Path, volumes: &Path) -> Pending {
    let mut out = Pending::default();
    let mut unfollowed: Vec<Journal> = journals(dir)
        .into_iter()
        .filter(|journal| !journal.followed)
        .collect();
    unfollowed.sort_by_key(|journal| journal.date);
    for mut journal in unfollowed {
        let root = PathBuf::from(&journal.root);
        let Ok(device) = files::mounted_device(&root, volumes) else {
            out.waiting += 1;
            continue;
        };
        journal.use_real_names(&root);
        let mut checker = Mover::new(&root, true);
        let mut moved = Vec::new();
        for step in journal.groups.iter().flatten().chain(&journal.returned) {
            let mut is_at = |rel: &str| {
                checker
                    .check(rel, Some(step.size), Some(step.modified))
                    .is_ok()
            };
            let (left, arrived) = (!is_at(&step.from), is_at(&step.to));
            if left && arrived {
                moved.push(Moved {
                    from: step.from.clone(),
                    to: step.to.clone(),
                });
            } else if !left && is_absent(&root.join(&step.to)) {
                moved.push(Moved {
                    from: step.to.clone(),
                    to: step.from.clone(),
                });
            }
        }
        if files::mounted_device(&root, volumes).ok() == Some(device) {
            out.ready.push(Unfollowed {
                id: journal.id,
                root: journal.root,
                label: journal.label,
                moved,
            });
        } else {
            out.waiting += 1;
        }
    }
    out
}

fn journals(dir: &Path) -> Vec<Journal> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
        })
        .filter_map(|path| load_journal(&path).ok())
        .collect()
}

fn history(dir: &Path) -> Vec<HistoryEntry> {
    let mut list: Vec<HistoryEntry> = journals(dir)
        .into_iter()
        .filter(|journal| !journal.groups.is_empty())
        .map(|journal| HistoryEntry {
            files: journal.groups.iter().map(Vec::len).sum(),
            id: journal.id,
            date: journal.date,
            root: journal.root,
            label: journal.label,
            finished: journal.finished,
        })
        .collect();
    list.sort_by_key(|entry| std::cmp::Reverse(entry.date));
    list
}

// ---------------------------------------------------------------------------
// Commandes
// ---------------------------------------------------------------------------

#[derive(Clone, Serialize)]
struct Progress {
    done: usize,
    total: usize,
}

/// Envoie l'avancée à l'interface, sans l'inonder.
fn reporter(app: AppHandle, total: usize) -> impl FnMut(usize) {
    let mut last: Option<Instant> = None;
    move |done| {
        if done == total || last.is_none_or(|last| last.elapsed() >= PROGRESS_INTERVAL) {
            last = Some(Instant::now());
            let _ = app.emit(PROGRESS_EVENT, Progress { done, total });
        }
    }
}

#[tauri::command]
pub async fn organize_files(
    app: AppHandle,
    roots: State<'_, AllowedRoots>,
    root: String,
    label: String,
    groups: Vec<Vec<Move>>,
) -> Result<Outcome, String> {
    let root = roots.check(&root)?;
    let dir = journal_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _alone = RUNNING.lock().unwrap_or_else(PoisonError::into_inner);
        CANCELLED.store(false, Ordering::SeqCst);
        let total = groups.iter().map(Vec::len).sum();
        organize(
            &dir,
            &root,
            Path::new(files::VOLUMES),
            label,
            groups,
            reporter(app, total),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn undo_organize(
    app: AppHandle,
    roots: State<'_, AllowedRoots>,
    id: String,
) -> Result<Outcome, String> {
    let dir = journal_dir(&app)?;
    let journal = load_journal(&journal_path(&dir, &id)?)?;
    let root = roots.check(&journal.root)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _alone = RUNNING.lock().unwrap_or_else(PoisonError::into_inner);
        CANCELLED.store(false, Ordering::SeqCst);
        let total = journal.groups.iter().map(Vec::len).sum();
        undo(
            &dir,
            &root,
            Path::new(files::VOLUMES),
            journal,
            reporter(app, total),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn cancel_organize() {
    CANCELLED.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub async fn organize_history(app: AppHandle) -> Result<Vec<HistoryEntry>, String> {
    Ok(history(&journal_dir(&app)?))
}

/// Déplacements que la bibliothèque n'a pas encore suivis (voir `pending`).
#[tauri::command]
pub async fn pending_moves(app: AppHandle) -> Result<Pending, String> {
    let dir = journal_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || pending(&dir, Path::new(files::VOLUMES)))
        .await
        .map_err(|error| error.to_string())
}

/// La bibliothèque est enregistrée avec les nouveaux chemins.
#[tauri::command]
pub async fn settle_organize(app: AppHandle, id: String) -> Result<(), String> {
    settle(&journal_dir(&app)?, &id)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Dossier d'essai et dossier du journal, neufs.
    fn setup(name: &str) -> (PathBuf, PathBuf) {
        let base =
            std::env::temp_dir().join(format!("metamap-rangement-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("Photos")).unwrap();
        let base = fs::canonicalize(base).unwrap();
        (base.join("Photos"), base.join("journal"))
    }

    fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn read(root: &Path, rel: &str) -> String {
        fs::read_to_string(root.join(rel)).unwrap_or_else(|_| format!("absent : {rel}"))
    }

    /// Tous les fichiers et dossiers, avec le contenu des fichiers.
    fn snapshot(root: &Path) -> BTreeSet<(String, String)> {
        list_names(root)
            .into_iter()
            .flat_map(|folder| {
                let files = folder
                    .files
                    .iter()
                    .map(|name| join_rel(&folder.rel, name))
                    .map(|rel| (rel.clone(), read(root, &rel)))
                    .collect::<Vec<_>>();
                files
                    .into_iter()
                    .chain([(format!("{}/", folder.rel), String::new())])
            })
            .collect()
    }

    fn step(from: &str, to: &str) -> Move {
        Move {
            from: from.into(),
            to: to.into(),
            size: None,
            modified: None,
        }
    }

    fn go(root: &Path, dir: &Path, groups: Vec<Vec<Move>>) -> Outcome {
        organize(
            dir,
            root,
            Path::new("/Volumes"),
            "Photos".into(),
            groups,
            |_| {},
        )
        .unwrap()
    }

    fn go_back(root: &Path, dir: &Path, id: &str) -> Outcome {
        let journal = load_journal(&journal_path(dir, id).unwrap()).unwrap();
        undo(dir, root, Path::new("/Volumes"), journal, |_| {}).unwrap()
    }

    #[test]
    fn moves_linked_files_and_puts_everything_back() {
        let (root, dir) = setup("aller-retour");
        write(&root, "DCIM/IMG_1.HEIC", "photo");
        write(&root, "DCIM/IMG_1.MOV", "vidéo");
        write(&root, "DCIM/IMG_2.JPG", "autre");
        let before = snapshot(&root);

        let outcome = go(
            &root,
            &dir,
            vec![
                vec![
                    step("DCIM/IMG_1.HEIC", "2024/2024-07/2024-07-14 Lyon/IMG_1.HEIC"),
                    step("DCIM/IMG_1.MOV", "2024/2024-07/2024-07-14 Lyon/IMG_1.MOV"),
                ],
                vec![step("DCIM/IMG_2.JPG", "2024/2024-07/IMG_2.JPG")],
            ],
        );
        assert_eq!(
            (outcome.moved.len(), outcome.problems.len(), outcome.stopped),
            (3, 0, None)
        );
        assert_eq!(
            read(&root, "2024/2024-07/2024-07-14 Lyon/IMG_1.MOV"),
            "vidéo"
        );
        assert_eq!(read(&root, "2024/2024-07/IMG_2.JPG"), "autre");
        // Le dossier vidé par le rangement est retiré.
        assert!(!root.join("DCIM").exists());

        // Le journal suffit à tout remettre en place : rien d'autre n'est gardé en mémoire.
        let entries = history(&dir);
        assert_eq!(
            (entries.len(), entries[0].files, entries[0].finished),
            (1, 3, true)
        );
        let back = go_back(&root, &dir, &entries[0].id);
        assert_eq!((back.moved.len(), back.problems.len()), (3, 0));
        assert_eq!(snapshot(&root), before);
        assert!(history(&dir).is_empty());
        settle(&dir, &entries[0].id).unwrap();
        assert!(journals(&dir).is_empty());
    }

    #[test]
    fn keeps_source_folders_that_still_hold_something() {
        let (root, dir) = setup("dossiers-gardes");
        write(&root, "a/b/IMG_1.JPG", "1");
        write(&root, "a/.reglages", "caché");
        write(&root, "vide/IMG_2.JPG", "2");
        fs::create_dir_all(root.join("deja-vide")).unwrap();
        go(
            &root,
            &dir,
            vec![
                vec![step("a/b/IMG_1.JPG", "2024/IMG_1.JPG")],
                vec![step("vide/IMG_2.JPG", "2024/IMG_2.JPG")],
            ],
        );
        assert!(!root.join("a/b").exists() && !root.join("vide").exists());
        assert_eq!(read(&root, "a/.reglages"), "caché");
        assert!(root.join("deja-vide").exists());
    }

    #[test]
    fn never_replaces_a_file_and_keeps_linked_files_together() {
        let (root, dir) = setup("sans-ecraser");
        write(&root, "a/IMG_1.JPG", "photo");
        write(&root, "a/IMG_1.xmp", "retouche");
        write(&root, "2024/IMG_1.xmp", "déjà là");
        let before = snapshot(&root);

        let outcome = go(
            &root,
            &dir,
            vec![vec![
                step("a/IMG_1.JPG", "2024/IMG_1.JPG"),
                step("a/IMG_1.xmp", "2024/IMG_1.xmp"),
            ]],
        );
        assert!(outcome.moved.is_empty() && outcome.id.is_none());
        assert_eq!(outcome.problems[0].problem, MoveProblem::Exists);
        assert_eq!(snapshot(&root), before);
        assert!(history(&dir).is_empty());
    }

    #[test]
    fn leaves_files_that_changed_since_they_were_read() {
        let (root, dir) = setup("modifie");
        write(&root, "a.jpg", "nouveau contenu");
        write(&root, "b.jpg", "photo");
        let changed = Move {
            size: Some(3),
            ..step("a.jpg", "2024/a.jpg")
        };
        let outcome = go(
            &root,
            &dir,
            vec![
                vec![changed],
                vec![step("absent.jpg", "2024/c.jpg")],
                vec![step("b.jpg", "2024/b.jpg")],
            ],
        );
        assert_eq!(outcome.moved.len(), 1);
        assert_eq!(
            outcome
                .problems
                .iter()
                .map(|failure| failure.problem)
                .collect::<Vec<_>>(),
            [MoveProblem::Changed, MoveProblem::Missing]
        );
        assert_eq!(read(&root, "a.jpg"), "nouveau contenu");
    }

    #[test]
    fn stays_inside_the_folder() {
        let (root, dir) = setup("dehors");
        write(&root, "a.jpg", "photo");
        write(root.parent().unwrap(), "secret.txt", "privé");
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.parent().unwrap(), root.join("lien")).unwrap();
        let outcome = go(
            &root,
            &dir,
            vec![
                vec![step("../secret.txt", "b.txt")],
                vec![step("lien/secret.txt", "b.txt")],
                vec![step("a.jpg", "../a.jpg")],
                vec![step("a.jpg", ".cache/a.jpg")],
                vec![step("a.jpg", "lien/a.jpg")],
            ],
        );
        assert!(outcome.moved.is_empty());
        assert_eq!(outcome.problems.len(), 5);
        assert_eq!(read(&root, "a.jpg"), "photo");
        assert_eq!(read(root.parent().unwrap(), "secret.txt"), "privé");
    }

    #[test]
    fn undo_spares_what_changed_after_the_move() {
        let (root, dir) = setup("retour-partiel");
        write(&root, "a.jpg", "a");
        write(&root, "b.jpg", "b");
        write(&root, "c.jpg", "c");
        let id = go(
            &root,
            &dir,
            vec![
                vec![step("a.jpg", "2024/a.jpg")],
                vec![step("b.jpg", "2024/b.jpg")],
                vec![step("c.jpg", "2024/c.jpg")],
            ],
        )
        .id
        .unwrap();
        // Depuis, a.jpg a été retouché, et un autre b.jpg a pris l'ancienne place.
        write(&root, "2024/a.jpg", "a retouché");
        write(&root, "b.jpg", "un autre b");
        let back = go_back(&root, &dir, &id);
        assert_eq!((back.moved.len(), back.problems.len()), (1, 2));
        assert_eq!(read(&root, "c.jpg"), "c");
        assert_eq!(read(&root, "2024/a.jpg"), "a retouché");
        assert_eq!(
            (read(&root, "2024/b.jpg"), read(&root, "b.jpg")),
            ("b".into(), "un autre b".into())
        );
        // Ce qui reste peut encore être remis en place une fois le nom libéré.
        assert_eq!(history(&dir)[0].files, 2);
        fs::remove_file(root.join("b.jpg")).unwrap();
        assert_eq!(go_back(&root, &dir, &id).moved.len(), 1);
        assert_eq!(read(&root, "b.jpg"), "b");
    }

    /// Remet le journal dans l'état d'avant le départ, comme si l'application s'était arrêtée.
    fn as_before_leaving(dir: &Path, id: &str, created: &[&str]) {
        let mut journal = load_journal(&journal_path(dir, id).unwrap()).unwrap();
        journal.finished = false;
        journal.created = created.iter().map(|dir| dir.to_string()).collect();
        save_journal(dir, &journal).unwrap();
    }

    #[test]
    fn an_interrupted_move_can_be_undone() {
        let (root, dir) = setup("interrompu");
        write(&root, "a.jpg", "a");
        write(&root, "b.jpg", "b");
        fs::create_dir_all(root.join("2023/Vide")).unwrap();
        let before = snapshot(&root);
        let groups = vec![
            vec![step("a.jpg", "2024/Été/a.jpg")],
            vec![step("b.jpg", "2023/Vide/b.jpg")],
        ];
        // Le journal d'avant le départ dit quels dossiers vont être créés, pas ceux déjà là.
        let planned: Vec<Vec<Step>> = groups
            .iter()
            .map(|group| {
                let entry = &group[0];
                vec![Step {
                    from: entry.from.clone(),
                    to: entry.to.clone(),
                    size: 0,
                    modified: 0.0,
                }]
            })
            .collect();
        let created = Locator::new(&root).missing_targets(&planned);
        assert_eq!(created, ["2024", "2024/Été"]);

        let id = go(&root, &dir, groups).id.unwrap();
        // Comme après une coupure : b.jpg n'est pas encore parti.
        as_before_leaving(&dir, &id, &["2024", "2024/Été"]);
        fs::rename(root.join("2023/Vide/b.jpg"), root.join("b.jpg")).unwrap();
        let back = go_back(&root, &dir, &id);
        assert_eq!((back.moved.len(), back.problems.len()), (1, 0));
        assert_eq!(snapshot(&root), before);
    }

    #[test]
    fn folders_differing_only_by_case_stay_apart() {
        let (root, dir) = setup("casse");
        write(&root, "DCIM/IMG_1.JPG", "1");
        write(&root, "dcim/IMG_2.JPG", "2");
        let before = snapshot(&root);
        // Sur la plupart des disques, c'est le même dossier : les deux fichiers y sont ensemble.
        let names = list_names(&root);
        let groups = names
            .iter()
            .flat_map(|folder| folder.files.iter().map(|name| join_rel(&folder.rel, name)))
            .map(|rel| vec![step(&rel, &format!("2024/{}", split_rel(&rel).1))])
            .collect();
        let id = go(&root, &dir, groups).id.unwrap();
        assert_eq!(go_back(&root, &dir, &id).moved.len(), 2);
        assert_eq!(snapshot(&root), before);
    }

    #[test]
    fn a_deleted_file_does_not_hold_back_the_others() {
        let (root, dir) = setup("fichier-supprime");
        write(&root, "IMG_1.HEIC", "photo");
        write(&root, "IMG_1.MOV", "vidéo");
        let id = go(
            &root,
            &dir,
            vec![vec![
                step("IMG_1.HEIC", "2024/IMG_1.HEIC"),
                step("IMG_1.MOV", "2024/IMG_1.MOV"),
            ]],
        )
        .id
        .unwrap();
        fs::remove_file(root.join("2024/IMG_1.MOV")).unwrap();
        let back = go_back(&root, &dir, &id);
        assert_eq!((back.moved.len(), back.problems.len()), (1, 1));
        assert_eq!(back.problems[0].problem, MoveProblem::Missing);
        assert_eq!(read(&root, "IMG_1.HEIC"), "photo");
        assert!(history(&dir).is_empty());
    }

    #[test]
    fn two_moves_can_be_undone_in_any_order() {
        let (root, dir) = setup("deux-rangements");
        write(&root, "a.jpg", "a");
        let before = snapshot(&root);
        let first = go(&root, &dir, vec![vec![step("a.jpg", "2024/a.jpg")]]);
        std::thread::sleep(Duration::from_millis(5));
        let second = go(&root, &dir, vec![vec![step("2024/a.jpg", "Lyon/a.jpg")]]);
        let (first, second) = (first.id.unwrap(), second.id.unwrap());
        // Le plus ancien d'abord : rien ne peut bouger, mais rien n'est oublié.
        let early = go_back(&root, &dir, &first);
        assert_eq!((early.moved.len(), early.problems.len()), (0, 1));
        assert_eq!(history(&dir).len(), 2);
        assert_eq!(go_back(&root, &dir, &second).moved.len(), 1);
        assert_eq!(go_back(&root, &dir, &first).moved.len(), 1);
        assert_eq!(snapshot(&root), before);
        assert!(history(&dir).is_empty());
    }

    #[test]
    fn accepts_dates_shifted_by_a_clock_change_when_undoing() {
        let hour = 3_600_000.0;
        assert!(is_clock_shift(
            1_720_944_900_000.0,
            1_720_944_900_000.0 + hour
        ));
        assert!(!is_clock_shift(1_720_944_900_000.0, 1_720_944_902_000.0));
        assert!(!is_clock_shift(0.0, 27.0 * hour));

        let (root, dir) = setup("heure-d-hiver");
        write(&root, "a.jpg", "a");
        write(&root, "b.jpg", "b");
        let id = go(
            &root,
            &dir,
            vec![
                vec![step("a.jpg", "2024/a.jpg")],
                vec![step("b.jpg", "2024/b.jpg")],
            ],
        )
        .id
        .unwrap();
        let shift = |name: &str, by: Duration| {
            let file = fs::File::options()
                .write(true)
                .open(root.join(name))
                .unwrap();
            let date = file.metadata().unwrap().modified().unwrap();
            file.set_modified(date - by).unwrap();
        };
        shift("2024/a.jpg", Duration::from_secs(3600));
        shift("2024/b.jpg", Duration::from_secs(100));
        let back = go_back(&root, &dir, &id);
        assert_eq!((back.moved.len(), back.problems.len()), (1, 1));
        assert_eq!(read(&root, "a.jpg"), "a");
        assert_eq!(back.problems[0].problem, MoveProblem::Changed);
    }

    #[test]
    fn the_library_catches_up_after_a_stop() {
        let (root, dir) = setup("bibliotheque");
        let volumes = Path::new("/Volumes");
        write(&root, "DCIM/a.jpg", "a");
        write(&root, "DCIM/b.jpg", "b");
        let id = go(
            &root,
            &dir,
            vec![
                vec![step("DCIM/a.jpg", "2024/a.jpg")],
                vec![step("DCIM/b.jpg", "2024/b.jpg")],
            ],
        )
        .id
        .unwrap();
        let moves = || -> Vec<(String, String)> {
            pending(&dir, volumes)
                .ready
                .into_iter()
                .flat_map(|entry| entry.moved)
                .map(|moved| (moved.from, moved.to))
                .collect()
        };
        let pair = |from: &str, to: &str| (from.to_string(), to.to_string());
        // Arrêt au milieu : a.jpg est arrivé, b.jpg n'est pas parti.
        as_before_leaving(&dir, &id, &["2024"]);
        fs::create_dir_all(root.join("DCIM")).unwrap();
        fs::rename(root.join("2024/b.jpg"), root.join("DCIM/b.jpg")).unwrap();
        assert_eq!(
            moves(),
            [
                pair("DCIM/a.jpg", "2024/a.jpg"),
                // Sans effet : la bibliothèque ne connaît pas ce chemin.
                pair("2024/b.jpg", "DCIM/b.jpg")
            ]
        );
        settle(&dir, &id).unwrap();
        assert!(moves().is_empty());

        // Au retour, le journal vidé attend que la bibliothèque ait suivi, mais n'est plus proposé.
        assert_eq!(go_back(&root, &dir, &id).moved.len(), 1);
        assert!(history(&dir).is_empty());
        assert_eq!(moves(), [pair("2024/a.jpg", "DCIM/a.jpg")]);
        settle(&dir, &id).unwrap();
        assert!(journals(&dir).is_empty() && settle(&dir, &id).is_ok());

        // Disque débranché : on ne sait pas, donc on attend.
        let id = go(&root, &dir, vec![vec![step("DCIM/a.jpg", "2024/a.jpg")]])
            .id
            .unwrap();
        let mut journal = load_journal(&journal_path(&dir, &id).unwrap()).unwrap();
        journal.root = "/Volumes/Disque absent/Photos".into();
        save_journal(&dir, &journal).unwrap();
        let state = pending(&dir, volumes);
        assert_eq!((state.ready.len(), state.waiting), (0, 1));
    }

    #[test]
    fn a_failed_last_save_does_not_hide_the_moves() {
        let (root, dir) = setup("journal-bloque");
        write(&root, "a.jpg", "a");
        let before = snapshot(&root);
        // Le fichier temporaire du journal devient impossible à écrire dès le premier déplacement.
        let blocked = dir.clone();
        let outcome = organize(
            &dir,
            &root,
            Path::new("/Volumes"),
            "Photos".into(),
            vec![vec![step("a.jpg", "2024/a.jpg")]],
            move |_| {
                let id = history(&blocked).remove(0).id;
                fs::create_dir_all(blocked.join(format!("{id}.json.tmp"))).unwrap();
            },
        )
        .unwrap();
        assert_eq!(outcome.moved.len(), 1);
        let entry = &history(&dir)[0];
        assert!(!entry.finished && entry.id == outcome.id.unwrap());
        assert_eq!(go_back(&root, &dir, &entry.id).moved.len(), 1);
        assert_eq!(snapshot(&root), before);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn uses_the_real_name_of_accented_folders() {
        let (root, dir) = setup("accents");
        // « é » écrit en deux caractères, comme sur un NAS ; l'interface demande la forme courte.
        write(&root, "Anne\u{0301}e/x.txt", "x");
        write(&root, "a.jpg", "a");
        let outcome = go(
            &root,
            &dir,
            vec![vec![step("a.jpg", "Ann\u{e9}e/2024/a.jpg")]],
        );
        assert_eq!(folded("Anne\u{0301}e"), folded("ANN\u{c9}E"));
        assert_eq!(outcome.moved[0].to, "Anne\u{0301}e/2024/a.jpg");
        assert_eq!(list_names(&root)[0].folders.len(), 1);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn accented_files_move_and_come_back() {
        let (root, dir) = setup("accents-fichiers");
        write(&root, "Clich\u{e9}.jpg", "court");
        write(&root, "Gou\u{0302}ter.jpg", "long");
        let before = snapshot(&root);
        // Les noms viennent toujours de la liste rendue par le disque, comme dans l'interface.
        let names = list_names(&root).remove(0).files;
        let groups = names
            .iter()
            .map(|name| vec![step(name, &format!("2024/\u{c9}t\u{e9}/{name}"))])
            .collect();
        let outcome = go(&root, &dir, groups);
        assert_eq!((outcome.moved.len(), outcome.problems.len()), (2, 0));
        let back = go_back(&root, &dir, &outcome.id.unwrap());
        assert_eq!((back.moved.len(), back.problems.len()), (2, 0));
        assert_eq!(snapshot(&root), before);
    }

    #[test]
    fn sees_what_is_beside_dcim() {
        let (root, _) = setup("carte");
        write(&root, "DCIM/100MSDCF/DSC1.JPG", "1");
        write(&root, "PRIVATE/AVCHD/x.bin", "2");
        assert_eq!(
            beside_dcim(&root.join("DCIM/100MSDCF")),
            ["DCIM", "PRIVATE"]
        );
        assert!(beside_dcim(&root).is_empty());
    }

    #[test]
    fn journal_ids_cannot_leave_their_folder() {
        let dir = Path::new("/tmp/journal");
        assert!(journal_path(dir, "1798460740441").is_ok());
        for id in ["", "../1", "1/2", "abc"] {
            assert!(journal_path(dir, id).is_err());
        }
    }
}
