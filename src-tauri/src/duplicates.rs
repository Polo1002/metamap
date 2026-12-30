//! Réunion de copies exactes : ce que macOS garde à côté du contenu (dates, étiquettes et commentaires du
//! Finder) passe sur la copie gardée, avant que les autres aillent à la corbeille de MetaMap.
//!
//! Le contenu des fichiers n'est jamais modifié. Avant de toucher à quoi que ce soit, chaque copie doit
//! être encore celle qui a été comparée, et les gros fichiers, dont seuls des morceaux ont été lus pour
//! les trouver, sont comparés en entier.

use crate::copy::{self, details};
use crate::files::{self, AllowedRoots};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::State;

/// Augmente à chaque « Arrêter » : tout ce qui a été demandé avant s'interrompt, même au milieu d'une
/// vidéo de plusieurs gigaoctets.
static TURN: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy)]
pub(crate) struct Turn(u64);

impl Turn {
    pub(crate) fn now() -> Self {
        Self(TURN.load(Ordering::SeqCst))
    }

    pub(crate) fn is_current(self) -> bool {
        TURN.load(Ordering::SeqCst) == self.0
    }
}

/// Arrête la recherche ou la réunion des doublons en cours.
#[tauri::command]
pub fn stop_duplicates() {
    TURN.fetch_add(1, Ordering::SeqCst);
}

/// Date exacte : un aller-retour par les millisecondes de JavaScript l'arrondirait.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileDate {
    seconds: i64,
    nanos: u32,
}

impl From<SystemTime> for FileDate {
    fn from(time: SystemTime) -> Self {
        match time.duration_since(UNIX_EPOCH) {
            Ok(after) => FileDate {
                seconds: after.as_secs() as i64,
                nanos: after.subsec_nanos(),
            },
            // Avant 1970 : secondes négatives, fraction toujours positive.
            Err(before) => {
                let before = before.duration();
                let whole = before.subsec_nanos() == 0;
                FileDate {
                    seconds: -(before.as_secs() as i64) - i64::from(!whole),
                    nanos: if whole {
                        0
                    } else {
                        1_000_000_000 - before.subsec_nanos()
                    },
                }
            }
        }
    }
}

impl FileDate {
    fn time(self) -> Option<SystemTime> {
        let seconds = Duration::from_secs(self.seconds.unsigned_abs());
        let start = if self.seconds < 0 {
            UNIX_EPOCH.checked_sub(seconds)
        } else {
            UNIX_EPOCH.checked_add(seconds)
        };
        start?.checked_add(Duration::from_nanos(u64::from(self.nanos)))
    }
}

/// Ce que macOS garde à côté du contenu d'un fichier.
#[derive(Debug, Serialize)]
pub struct CopyDetails {
    created: Option<FileDate>,
    modified: FileDate,
    /// Étiquettes, commentaires… : nom, et empreinte de la valeur, pour savoir si deux copies ont la même.
    marks: BTreeMap<String, String>,
}

fn describe(path: &Path) -> io::Result<CopyDetails> {
    let metadata = fs::metadata(path)?;
    let short = |value: Vec<u8>| {
        Sha256::digest(value)[..8]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    };
    Ok(CopyDetails {
        created: metadata.created().ok().map(FileDate::from),
        modified: metadata.modified()?.into(),
        marks: details::all_marks(path)
            .into_iter()
            .map(|(name, value)| (name, short(value)))
            .collect(),
    })
}

/// Détails des copies, dans l'ordre demandé ; `None` pour un fichier illisible.
#[tauri::command]
pub async fn describe_copies(
    roots: State<'_, AllowedRoots>,
    paths: Vec<String>,
) -> Result<Vec<Option<CopyDetails>>, String> {
    let checked: Vec<Option<PathBuf>> = paths.iter().map(|path| roots.check(path).ok()).collect();
    tauri::async_runtime::spawn_blocking(move || {
        checked
            .into_iter()
            .map(|path| path.and_then(|path| describe(&path).ok()))
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

/// Un fichier tel qu'il a été lu.
#[derive(Debug, Deserialize)]
pub struct KnownFile {
    path: String,
    size: u64,
    modified: f64,
}

/// Étiquette à reprendre d'une autre copie.
#[derive(Debug, Deserialize)]
pub struct MarkToCopy {
    from: String,
    name: String,
}

#[derive(Debug, Deserialize)]
pub struct UniteRequest {
    keep: KnownFile,
    /// Copies qui iront à la corbeille ; vide pour rendre ses dates à un fichier (annulation).
    others: Vec<KnownFile>,
    created: Option<FileDate>,
    modified: Option<FileDate>,
    #[serde(default)]
    marks: Vec<MarkToCopy>,
    /// Étiquettes à retirer (annulation).
    #[serde(default)]
    unmark: Vec<String>,
}

/// Pourquoi un groupe a été laissé tel quel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UniteProblem {
    /// Fichier ou disque absent.
    Missing,
    /// Fichier modifié depuis la comparaison.
    Changed,
    /// Comparés en entier, les fichiers ne sont pas identiques.
    Different,
    /// Date ou étiquette refusée : fichier verrouillé, disque en lecture seule.
    Refused,
    /// « Arrêter » demandé avant d'y toucher.
    Stopped,
}

#[derive(Debug, Serialize)]
pub struct UniteOutcome {
    problem: Option<UniteProblem>,
    message: Option<String>,
    /// Date de modification du fichier gardé, une fois tout reporté.
    modified: f64,
}

type Failure = (UniteProblem, String);

fn missing(error: impl ToString) -> Failure {
    (UniteProblem::Missing, error.to_string())
}

fn refused(error: impl ToString) -> Failure {
    (UniteProblem::Refused, error.to_string())
}

/// Les fichiers ont-ils le même contenu, du premier au dernier octet ? Lus l'un après l'autre : sur un
/// disque dur, passer sans cesse de l'un à l'autre serait bien plus lent.
fn same_contents(paths: &[&Path], wanted: &dyn Fn() -> bool) -> io::Result<bool> {
    let expected = files::hash_file_while(paths[0], wanted)?;
    for path in &paths[1..] {
        if files::hash_file_while(path, wanted)? != expected {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Donne au fichier gardé ses dates, puis ses étiquettes. Au premier refus, ce qui a changé est défait.
fn carry(
    request: &UniteRequest,
    keep: &Path,
    check: impl Fn(&str) -> Result<PathBuf, String>,
) -> Result<(), Failure> {
    let current = fs::metadata(keep).map_err(missing)?;
    let modified_before = current.modified().map_err(missing)?;
    let created_before = current.created().ok();
    let dated = request.created.is_some() || request.modified.is_some();
    if dated {
        let wanted = |date: Option<FileDate>| date.and_then(FileDate::time);
        let modified = wanted(request.modified).unwrap_or(modified_before);
        let created = wanted(request.created).or(created_before);
        if !copy::set_dates(keep, modified, created) {
            copy::set_dates(keep, modified_before, created_before);
            return Err(refused("le disque n’a pas gardé la date"));
        }
    }
    let mut added: Vec<&str> = Vec::new();
    let marked = request
        .marks
        .iter()
        .try_for_each(|mark| {
            let from = check(&mark.from).map_err(io::Error::other)?;
            details::copy_mark(&from, keep, &mark.name)?;
            added.push(&mark.name);
            Ok(())
        })
        .and_then(|()| {
            let mut unmark = request.unmark.iter();
            unmark.try_for_each(|name| details::remove_mark(keep, name))
        });
    marked.map_err(|error: io::Error| {
        for name in &added {
            let _ = details::remove_mark(keep, name);
        }
        if dated {
            copy::set_dates(keep, modified_before, created_before);
        }
        refused(error)
    })
}

fn stopped() -> Failure {
    (UniteProblem::Stopped, "arrêté".into())
}

/// `wanted` devient faux quand on demande l'arrêt. Une fois les fichiers comparés, le report va
/// toujours à son terme : jamais une copie gardée à moitié à jour.
fn unite(
    request: &UniteRequest,
    check: impl Fn(&str) -> Result<PathBuf, String>,
    wanted: &dyn Fn() -> bool,
) -> Result<f64, Failure> {
    if !wanted() {
        return Err(stopped());
    }
    let mut paths = Vec::new();
    for file in std::iter::once(&request.keep).chain(&request.others) {
        let path = check(&file.path).map_err(missing)?;
        files::check_unchanged(&path, file.size, file.modified).map_err(|(problem, message)| {
            match problem {
                files::TrashProblem::Missing => (UniteProblem::Missing, message),
                _ => (UniteProblem::Changed, message),
            }
        })?;
        paths.push(path);
    }
    // Un même fichier atteint par deux chemins n'est pas une copie : le mettre à la corbeille le perdrait.
    let identities: HashSet<(u64, u64)> = paths.iter().filter_map(|path| identity(path)).collect();
    if paths.iter().collect::<HashSet<_>>().len() < paths.len() || identities.len() < paths.len() {
        return Err((
            UniteProblem::Different,
            "un seul et même fichier, vu à deux endroits".into(),
        ));
    }
    let views: Vec<&Path> = paths.iter().map(PathBuf::as_path).collect();
    if request.keep.size > files::READ_WHOLE && views.len() > 1 {
        let same = same_contents(&views, wanted).map_err(|error| match error.kind() {
            io::ErrorKind::Interrupted if !wanted() => stopped(),
            _ => missing(error),
        })?;
        if !same {
            return Err((
                UniteProblem::Different,
                "les fichiers diffèrent une fois lus en entier".into(),
            ));
        }
    }

    let keep = views[0];
    carry(request, keep, check)?;
    fs::metadata(keep)
        .map(|metadata| files::modified_ms(&metadata))
        .map_err(missing)
}

#[cfg(unix)]
fn identity(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let metadata = fs::metadata(path).ok()?;
    Some((metadata.dev(), metadata.ino()))
}

#[cfg(not(unix))]
fn identity(path: &Path) -> Option<(u64, u64)> {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    std::hash::Hash::hash(path, &mut hasher);
    Some((0, std::hash::Hasher::finish(&hasher)))
}

/// Reporte dates et étiquettes sur la copie gardée de chaque groupe. Les autres copies ne sont pas
/// touchées : l'interface ne les met à la corbeille que pour les groupes sans problème.
#[tauri::command]
pub async fn unite_copies(
    roots: State<'_, AllowedRoots>,
    groups: Vec<UniteRequest>,
) -> Result<Vec<UniteOutcome>, String> {
    let roots = roots.snapshot();
    let turn = Turn::now();
    tauri::async_runtime::spawn_blocking(move || {
        let wanted = || turn.is_current();
        groups
            .iter()
            .map(
                |request| match unite(request, |path| roots.check(path), &wanted) {
                    Ok(modified) => UniteOutcome {
                        problem: None,
                        message: None,
                        modified,
                    },
                    Err((problem, message)) => UniteOutcome {
                        problem: Some(problem),
                        message: Some(message),
                        modified: request.keep.modified,
                    },
                },
            )
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("metamap-doublons-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    const fn date(seconds: i64, nanos: u32) -> FileDate {
        FileDate { seconds, nanos }
    }

    fn write(path: &Path, contents: &[u8], modified: FileDate, created: FileDate) -> KnownFile {
        fs::write(path, contents).unwrap();
        assert!(copy::set_dates(
            path,
            modified.time().unwrap(),
            created.time()
        ));
        known(path)
    }

    fn known(path: &Path) -> KnownFile {
        let metadata = fs::metadata(path).unwrap();
        KnownFile {
            path: path.to_string_lossy().into_owned(),
            size: metadata.len(),
            modified: files::modified_ms(&metadata),
        }
    }

    fn request(keep: KnownFile, others: Vec<KnownFile>) -> UniteRequest {
        UniteRequest {
            keep,
            others,
            created: None,
            modified: None,
            marks: Vec::new(),
            unmark: Vec::new(),
        }
    }

    fn run(request: &UniteRequest) -> Result<f64, Failure> {
        run_while(request, &|| true)
    }

    fn run_while(request: &UniteRequest, wanted: &dyn Fn() -> bool) -> Result<f64, Failure> {
        unite(
            request,
            |path| fs::canonicalize(path).map_err(|error| error.to_string()),
            wanted,
        )
    }

    /// Vidéo de plusieurs mégaoctets : l'arrêt n'attend pas la fin de la lecture, et rien ne change.
    #[test]
    fn stopping_leaves_the_kept_copy_untouched() {
        let dir = temp_dir("arret");
        let (old, recent) = (date(1_400_000_000, 0), date(1_600_000_000, 0));
        let big = vec![3u8; files::READ_WHOLE as usize + 4096];
        let keep = write(&dir.join("a.mov"), &big, recent, recent);
        let other = write(&dir.join("b.mov"), &big, old, old);
        let mut request = request(keep, vec![other]);
        request.modified = Some(old);
        let asked = std::cell::Cell::new(0);
        let stopped = run_while(&request, &|| {
            asked.set(asked.get() + 1);
            asked.get() < 4
        });
        assert_eq!(stopped.unwrap_err().0, UniteProblem::Stopped);
        assert_eq!(asked.get(), 5, "arrêt au mégaoctet près");
        assert_eq!(known(&dir.join("a.mov")).modified, request.keep.modified);
        assert!(run_while(&request, &|| true).unwrap() < request.keep.modified);

        let before = Turn::now();
        stop_duplicates();
        assert!(!before.is_current() && Turn::now().is_current());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn exact_dates_survive_the_round_trip() {
        for wanted in [
            date(1_500_000_000, 123_456_789),
            date(-86_400, 500),
            date(0, 0),
        ] {
            assert_eq!(FileDate::from(wanted.time().unwrap()), wanted);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_kept_copy_takes_the_oldest_dates_and_the_tags_then_gives_them_back() {
        let dir = temp_dir("dates");
        let tags = "com.apple.metadata:_kMDItemUserTags";
        let (old, recent) = (date(1_400_000_000, 5), date(1_600_000_000, 987_654_321));
        let keep = write(&dir.join("a.jpg"), b"photo", recent, recent);
        write(&dir.join("b.jpg"), b"photo", old, old);
        details::set_mark(&dir.join("b.jpg"), tags, b"Rouge").unwrap();
        let other = known(&dir.join("b.jpg"));
        let before = describe(&dir.join("a.jpg")).unwrap();
        assert_eq!(before.modified, recent);
        assert!(before.marks.is_empty());

        let mut merge = request(keep, vec![other]);
        merge.modified = Some(old);
        merge.created = Some(old);
        merge.marks.push(MarkToCopy {
            from: dir.join("b.jpg").to_string_lossy().into_owned(),
            name: tags.into(),
        });
        assert_eq!(run(&merge).unwrap(), 1_400_000_000_000.0);
        let merged = describe(&dir.join("a.jpg")).unwrap();
        assert_eq!((merged.modified, merged.created), (old, Some(old)));
        assert_eq!(merged.marks, describe(&dir.join("b.jpg")).unwrap().marks);
        assert_eq!(fs::read(dir.join("a.jpg")).unwrap(), b"photo");
        assert!(dir.join("b.jpg").exists());

        // Annulation : dates à la nanoseconde près, et plus d'étiquette.
        let mut back = request(known(&dir.join("a.jpg")), Vec::new());
        back.modified = Some(before.modified);
        back.created = before.created;
        back.unmark.push(tags.into());
        run(&back).unwrap();
        let restored = describe(&dir.join("a.jpg")).unwrap();
        assert_eq!(restored.modified, before.modified);
        assert_eq!(restored.created, before.created);
        assert!(restored.marks.is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_group_that_is_not_what_was_compared_is_left_alone() {
        let dir = temp_dir("refus");
        let old = date(1_400_000_000, 0);
        let recent = date(1_600_000_000, 0);
        // Gros fichiers, même taille, un seul octet différent hors des morceaux lus à la recherche.
        let size = files::READ_WHOLE as usize + 3_000_000;
        let mut contents = vec![7u8; size];
        let keep = write(&dir.join("a.mp4"), &contents, recent, recent);
        write(&dir.join("vraie copie.mp4"), &contents, old, old);
        contents[1_500_000] = 8;
        write(&dir.join("autre.mp4"), &contents, old, old);

        let problem = |request: &UniteRequest| run(request).unwrap_err().0;
        let mut merge = request(keep, vec![known(&dir.join("autre.mp4"))]);
        merge.modified = Some(old);
        assert_eq!(problem(&merge), UniteProblem::Different);

        merge.others = vec![known(&dir.join("vraie copie.mp4"))];
        merge.others[0].modified += 5_000.0;
        assert_eq!(problem(&merge), UniteProblem::Changed);

        merge.others[0].path = dir.join("absente.mp4").to_string_lossy().into_owned();
        assert_eq!(problem(&merge), UniteProblem::Missing);

        // Le même fichier par deux chemins (lien, dossier vu deux fois).
        merge.others = vec![known(&dir.join("a.mp4"))];
        assert_eq!(problem(&merge), UniteProblem::Different);
        #[cfg(unix)]
        {
            fs::hard_link(dir.join("a.mp4"), dir.join("lien.mp4")).unwrap();
            merge.others = vec![known(&dir.join("lien.mp4"))];
            assert_eq!(problem(&merge), UniteProblem::Different);
        }

        // Aucun refus n'a changé la date de la copie gardée.
        assert_eq!(known(&dir.join("a.mp4")).modified, 1_600_000_000_000.0);
        merge.others = vec![known(&dir.join("vraie copie.mp4"))];
        assert_eq!(run(&merge).unwrap(), 1_400_000_000_000.0);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_locked_file_keeps_its_dates_and_says_so() {
        let dir = temp_dir("verrou");
        let recent = date(1_600_000_000, 0);
        let keep = write(&dir.join("a.jpg"), b"photo", recent, recent);
        let other = write(&dir.join("b.jpg"), b"photo", recent, recent);
        details::restore_flags(&dir.join("a.jpg"), libc::UF_IMMUTABLE);
        let mut merge = request(keep, vec![other]);
        merge.modified = Some(date(1_400_000_000, 0));
        assert_eq!(run(&merge).unwrap_err().0, UniteProblem::Refused);
        details::unlock(&dir.join("a.jpg"));
        assert_eq!(known(&dir.join("a.jpg")).modified, 1_600_000_000_000.0);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// L'interface envoie ces noms exacts (`UniteRequest` dans src/platform/desktop.ts).
    #[test]
    fn reads_what_the_interface_sends() {
        let sent = r#"{"keep":{"path":"/a.jpg","size":5,"modified":1400000000000.5},"others":[],"created":null,
            "modified":{"seconds":-5,"nanos":7},"marks":[{"from":"/b.jpg","name":"x"}]}"#;
        let request: UniteRequest = serde_json::from_str(sent).unwrap();
        assert_eq!(request.modified, Some(date(-5, 7)));
        assert_eq!(request.marks[0].from, "/b.jpg");
        assert!(request.unmark.is_empty());
        let outcome = serde_json::to_value(UniteOutcome {
            problem: Some(UniteProblem::Different),
            message: None,
            modified: 1.0,
        });
        assert_eq!(outcome.unwrap()["problem"], "different");
    }

    /// Essai sur un vrai disque : `METAMAP_VOLUME=/Volumes/Essai cargo test --lib doublons_sur_disque -- --ignored`
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn doublons_sur_disque() {
        let volume = PathBuf::from(std::env::var("METAMAP_VOLUME").expect("METAMAP_VOLUME"));
        let tags = "com.apple.metadata:_kMDItemUserTags";
        let (old, recent) = (date(1_400_000_000, 0), date(1_600_000_000, 0));
        let contents: Vec<u8> = (0..5_000_000).map(|index| (index % 253) as u8).collect();
        let keep = write(&volume.join("Été.jpg"), &contents, recent, recent);
        write(&volume.join("copie.jpg"), &contents, old, old);
        details::set_mark(&volume.join("copie.jpg"), tags, b"Rouge").unwrap();
        assert!(copy::set_dates(
            &volume.join("copie.jpg"),
            old.time().unwrap(),
            old.time()
        ));
        let mut merge = request(keep, vec![known(&volume.join("copie.jpg"))]);
        merge.modified = Some(old);
        merge.created = Some(old);
        merge.marks.push(MarkToCopy {
            from: volume.join("copie.jpg").to_string_lossy().into_owned(),
            name: tags.into(),
        });
        assert_eq!(run(&merge).unwrap(), 1_400_000_000_000.0);
        let merged = describe(&volume.join("Été.jpg")).unwrap();
        println!("{merged:?}");
        assert_eq!((merged.modified, merged.created), (old, Some(old)));
        assert!(merged.marks.contains_key(tags));
        assert_eq!(fs::read(volume.join("Été.jpg")).unwrap(), contents);
    }
}
