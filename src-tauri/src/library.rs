//! Données de la bibliothèque : favoris, albums, corbeille, dossiers, réglages et noms de lieux,
//! dans un fichier `bibliotheque.json` du dossier de l'application
//! (`~/Library/Application Support/com.polo1002.metamap/`).
//!
//! L'interface envoie chaque changement ; un fil d'enregistrement l'écrit peu après, d'un coup
//! (fichier temporaire puis renommage : jamais de fichier à moitié écrit). Avant le premier
//! enregistrement de la journée, l'état précédent est copié dans `sauvegardes/` ; restaurer ou
//! importer une sauvegarde copie d'abord l'état courant. À la fermeture, ce qui reste à écrire
//! l'est aussitôt. Un fichier illisible est mis de côté et la sauvegarde la plus récente reprise.

use serde::Serialize;
use serde::de::IgnoredAny;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_dialog::DialogExt;

const FILE_NAME: &str = "bibliotheque.json";
const BACKUP_DIR: &str = "sauvegardes";
const FORMAT: &str = "metamap-library";
const VERSION: u64 = 1;
/// Copies quotidiennes gardées (une par jour d'utilisation).
const DAILY_KEPT: usize = 14;
/// Copies faites avant une restauration ou un import.
const SAFETY_KEPT: usize = 6;
/// Délai avant l'écriture : une rafale de changements donne une seule écriture.
const SAVE_DELAY: Duration = Duration::from_millis(400);
const RETRY_DELAY: Duration = Duration::from_secs(5);

/// Valeurs enregistrées : clé de l'interface vers texte JSON, gardé tel quel.
type Values = BTreeMap<String, String>;

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadReport {
    /// Des données ont été trouvées (fichier, ou sauvegarde reprise).
    found: bool,
    /// Sauvegarde reprise parce que le fichier manquait ou était illisible.
    recovered_from: Option<String>,
    /// Nom sous lequel le fichier illisible a été mis de côté.
    damaged_copy: Option<String>,
}

#[derive(Default)]
struct Inner {
    dir: Option<PathBuf>,
    values: Values,
    dirty: bool,
    /// Augmente à chaque changement : une écriture ne marque « à jour » que l'état qu'elle a écrit.
    generation: u64,
    report: LoadReport,
    last_error: Option<String>,
}

#[derive(Default)]
pub struct Library {
    inner: Mutex<Inner>,
    changed: Condvar,
    /// Une seule écriture à la fois.
    writing: Mutex<()>,
}

fn relock<T>(result: std::sync::LockResult<MutexGuard<'_, T>>) -> MutexGuard<'_, T> {
    result.unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Library {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        relock(self.inner.lock())
    }

    fn dir(&self) -> Result<PathBuf, String> {
        self.lock()
            .dir
            .clone()
            .ok_or_else(|| "Dossier de l'application introuvable".to_string())
    }

    fn mark_changed(&self, inner: &mut Inner) {
        inner.dirty = true;
        inner.generation += 1;
        self.changed.notify_all();
    }

    fn set(&self, key: String, json: String) {
        let mut inner = self.lock();
        if inner.values.get(&key) == Some(&json) {
            return;
        }
        inner.values.insert(key, json);
        self.mark_changed(&mut inner);
    }

    /// Écrit l'état s'il a changé depuis la dernière écriture.
    pub fn save_now(&self) -> Result<(), String> {
        let _writing = relock(self.writing.lock());
        let (dir, snapshot, generation) = {
            let inner = self.lock();
            if !inner.dirty {
                return Ok(());
            }
            let dir = inner
                .dir
                .clone()
                .ok_or("Dossier de l'application introuvable")?;
            (dir, inner.values.clone(), inner.generation)
        };
        let result = write_state(&dir, &snapshot, SystemTime::now()).map_err(|error| {
            format!(
                "Enregistrement impossible dans {} : {error}",
                dir.join(FILE_NAME).display()
            )
        });
        let mut inner = self.lock();
        match &result {
            Ok(()) => {
                if inner.generation == generation {
                    inner.dirty = false;
                }
                inner.last_error = None;
            }
            Err(error) => inner.last_error = Some(error.clone()),
        }
        result
    }

    /// Remplace toutes les données (restauration, import), après avoir copié l'état courant.
    fn replace(&self, values: Values, reason: &str) -> Result<(), String> {
        self.save_now()?;
        let _writing = relock(self.writing.lock());
        let dir = self.dir()?;
        let now = SystemTime::now();
        safety_copy(&dir, reason, now)
            .map_err(|error| format!("Copie de l'état actuel impossible : {error}"))?;
        write_state(&dir, &values, now)
            .map_err(|error| format!("Enregistrement impossible : {error}"))?;
        let mut inner = self.lock();
        inner.values = values;
        inner.generation += 1;
        inner.dirty = false;
        inner.last_error = None;
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Fichier et sauvegardes
// ---------------------------------------------------------------------------

fn file_path(dir: &Path) -> PathBuf {
    dir.join(FILE_NAME)
}

fn backup_dir(dir: &Path) -> PathBuf {
    dir.join(BACKUP_DIR)
}

fn millis(time: SystemTime) -> f64 {
    time.duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as f64)
        .unwrap_or(0.0)
}

/// Date et heure UTC : (année, mois, jour, heure, minute, seconde).
fn utc_parts(time: SystemTime) -> (i64, u32, u32, u32, u32, u32) {
    let seconds = time
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0);
    let days = seconds.div_euclid(86_400);
    let rest = seconds.rem_euclid(86_400);
    // Calendrier grégorien à partir d'un nombre de jours (algorithme de Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (
        year,
        month as u32,
        day as u32,
        (rest / 3600) as u32,
        (rest % 3600 / 60) as u32,
        (rest % 60) as u32,
    )
}

fn date_stamp(time: SystemTime) -> String {
    let (year, month, day, ..) = utc_parts(time);
    format!("{year:04}-{month:02}-{day:02}")
}

fn time_stamp(time: SystemTime) -> String {
    let (.., hour, minute, second) = utc_parts(time);
    format!("{hour:02}{minute:02}{second:02}")
}

/// Contenu du fichier. Les valeurs sont recopiées telles quelles, sans être relues.
fn serialize(values: &Values, saved_at: SystemTime) -> String {
    let size: usize = values
        .iter()
        .map(|(key, json)| key.len() + json.len() + 4)
        .sum();
    let mut out = String::with_capacity(size + 128);
    out.push_str(&format!(
        "{{\"format\":\"{FORMAT}\",\"version\":{VERSION},\"savedAt\":{},\"data\":{{",
        millis(saved_at)
    ));
    for (index, (key, json)) in values.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(&Value::String(key.clone()).to_string());
        out.push(':');
        out.push_str(json);
    }
    out.push_str("}}\n");
    out
}

/// Lit une sauvegarde de MetaMap ; refuse tout autre fichier.
fn parse(text: &str) -> Result<Values, String> {
    let value: Value =
        serde_json::from_str(text).map_err(|error| format!("fichier illisible ({error})"))?;
    let object = value
        .as_object()
        .filter(|object| object.get("format").and_then(Value::as_str) == Some(FORMAT))
        .ok_or("ce fichier n'est pas une sauvegarde de MetaMap")?;
    if object.get("version").and_then(Value::as_u64).unwrap_or(0) > VERSION {
        return Err("sauvegarde faite par une version plus récente de MetaMap".into());
    }
    let data = object
        .get("data")
        .and_then(Value::as_object)
        .ok_or("sauvegarde sans données")?;
    Ok(data
        .iter()
        .map(|(key, value)| (key.clone(), value.to_string()))
        .collect())
}

/// Écrit dans un fichier temporaire, force l'écriture sur le disque, puis remplace l'ancien.
pub(crate) fn write_atomically(path: &Path, contents: &[u8]) -> io::Result<()> {
    let mut temporary = path.as_os_str().to_owned();
    temporary.push(".tmp");
    let temporary = PathBuf::from(temporary);
    {
        let mut file = fs::File::create(&temporary)?;
        file.write_all(contents)?;
        file.sync_all()?;
    }
    fs::rename(&temporary, path)
}

/// Copie qui garde la date de modification : elle indique l'état enregistré, pas l'heure de la copie.
fn copy_keeping_date(from: &Path, to: &Path) -> io::Result<()> {
    let modified = fs::metadata(from)?.modified()?;
    fs::copy(from, to)?;
    fs::File::options()
        .write(true)
        .open(to)?
        .set_modified(modified)
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum BackupKind {
    Daily,
    BeforeRestore,
    BeforeImport,
}

struct BackupFile {
    name: String,
    path: PathBuf,
    modified: SystemTime,
    size: u64,
    kind: BackupKind,
}

const DAILY_PREFIX: &str = "bibliotheque-";
const BEFORE_RESTORE: &str = "avant-restauration";
const BEFORE_IMPORT: &str = "avant-import";

fn backup_kind(name: &str) -> Option<BackupKind> {
    let stem = name.strip_prefix(DAILY_PREFIX)?.strip_suffix(".json")?;
    if stem.ends_with(BEFORE_RESTORE) {
        Some(BackupKind::BeforeRestore)
    } else if stem.ends_with(BEFORE_IMPORT) {
        Some(BackupKind::BeforeImport)
    } else if stem.len() == 10
        && stem
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'-')
    {
        Some(BackupKind::Daily)
    } else {
        None
    }
}

/// Sauvegardes, de la plus récente à la plus ancienne.
fn list_backups(dir: &Path) -> Vec<BackupFile> {
    let Ok(entries) = fs::read_dir(backup_dir(dir)) else {
        return Vec::new();
    };
    let mut backups: Vec<BackupFile> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let kind = backup_kind(&name)?;
            let metadata = entry.metadata().ok()?;
            Some(BackupFile {
                path: entry.path(),
                modified: metadata.modified().unwrap_or(UNIX_EPOCH),
                size: metadata.len(),
                kind,
                name,
            })
        })
        .collect();
    backups.sort_by(|a, b| {
        b.modified
            .cmp(&a.modified)
            .then_with(|| b.name.cmp(&a.name))
    });
    backups
}

/// Supprime les copies les plus anciennes au-delà du nombre gardé.
fn prune(dir: &Path) {
    let mut daily = 0;
    let mut safety = 0;
    for backup in list_backups(dir) {
        let count = if backup.kind == BackupKind::Daily {
            &mut daily
        } else {
            &mut safety
        };
        *count += 1;
        let kept = if backup.kind == BackupKind::Daily {
            DAILY_KEPT
        } else {
            SAFETY_KEPT
        };
        if *count > kept {
            let _ = fs::remove_file(&backup.path);
        }
    }
}

/// Avant le premier enregistrement de la journée : copie de l'état précédent.
fn daily_backup(dir: &Path, now: SystemTime) -> io::Result<()> {
    let main = file_path(dir);
    if !main.exists() {
        return Ok(());
    }
    let target = backup_dir(dir).join(format!("{DAILY_PREFIX}{}.json", date_stamp(now)));
    if target.exists() {
        return Ok(());
    }
    fs::create_dir_all(backup_dir(dir))?;
    copy_keeping_date(&main, &target)?;
    prune(dir);
    Ok(())
}

/// Copie de l'état courant avant de le remplacer.
fn safety_copy(dir: &Path, reason: &str, now: SystemTime) -> io::Result<()> {
    let main = file_path(dir);
    if !main.exists() {
        return Ok(());
    }
    fs::create_dir_all(backup_dir(dir))?;
    let name = format!(
        "{DAILY_PREFIX}{}-{}-{reason}.json",
        date_stamp(now),
        time_stamp(now)
    );
    copy_keeping_date(&main, &backup_dir(dir).join(name))?;
    prune(dir);
    Ok(())
}

fn write_state(dir: &Path, values: &Values, now: SystemTime) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    if let Err(error) = daily_backup(dir, now) {
        // La sauvegarde du jour manque, mais l'enregistrement lui-même ne doit pas échouer pour autant.
        eprintln!("MetaMap : sauvegarde du jour impossible : {error}");
    }
    write_atomically(&file_path(dir), serialize(values, now).as_bytes())
}

/// Lit le fichier ; s'il manque ou est illisible, reprend la sauvegarde lisible la plus récente.
/// Renvoie aussi `true` s'il faut réécrire le fichier.
fn load_dir(dir: &Path, now: SystemTime) -> (Values, LoadReport, bool) {
    let main = file_path(dir);
    let mut report = LoadReport::default();
    match fs::read_to_string(&main) {
        Ok(text) => match parse(&text) {
            Ok(values) => {
                report.found = true;
                return (values, report, false);
            }
            Err(_) => {
                let name = format!(
                    "{DAILY_PREFIX}illisible-{}-{}.json",
                    date_stamp(now),
                    time_stamp(now)
                );
                if fs::rename(&main, dir.join(&name)).is_ok() {
                    report.damaged_copy = Some(name);
                }
            }
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => report.damaged_copy = Some(FILE_NAME.to_string()),
    }
    for backup in list_backups(dir) {
        let Ok(text) = fs::read_to_string(&backup.path) else {
            continue;
        };
        if let Ok(values) = parse(&text) {
            report.found = true;
            report.recovered_from = Some(backup.name);
            return (values, report, true);
        }
    }
    (Values::new(), report, false)
}

// ---------------------------------------------------------------------------
// Démarrage, fil d'enregistrement, fermeture
// ---------------------------------------------------------------------------

/// Charge les données et lance le fil d'enregistrement.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let library = app.state::<Library>();
    {
        let mut inner = library.lock();
        inner.dir = app.path().app_data_dir().ok();
        if let Some(dir) = inner.dir.clone() {
            let (values, report, rewrite) = load_dir(&dir, SystemTime::now());
            inner.values = values;
            inner.report = report;
            if rewrite {
                library.mark_changed(&mut inner);
            }
        }
    }
    let handle = app.clone();
    std::thread::spawn(move || save_loop(handle));
}

fn save_loop<R: Runtime>(app: AppHandle<R>) {
    let library = app.state::<Library>();
    loop {
        {
            let mut inner = library.lock();
            while !inner.dirty {
                inner = relock(library.changed.wait(inner));
            }
        }
        std::thread::sleep(SAVE_DELAY);
        if let Err(error) = library.save_now() {
            let _ = app.emit("library-error", &error);
            std::thread::sleep(RETRY_DELAY);
        }
    }
}

/// À la fermeture de l'application : écrit ce qui reste.
pub fn flush<R: Runtime>(app: &AppHandle<R>) {
    if let Err(error) = app.state::<Library>().save_now() {
        eprintln!("MetaMap : {error}");
    }
}

// ---------------------------------------------------------------------------
// Commandes de l'interface
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loaded {
    values: Values,
    report: LoadReport,
}

#[tauri::command]
pub fn library_load(library: State<Library>) -> Loaded {
    let inner = library.lock();
    Loaded {
        values: inner.values.clone(),
        report: inner.report.clone(),
    }
}

fn check_json(key: &str, json: &str) -> Result<(), String> {
    serde_json::from_str::<IgnoredAny>(json)
        .map(|_| ())
        .map_err(|error| format!("Valeur illisible pour « {key} » : {error}"))
}

/// Commande synchrone : exécutée dans l'ordre d'envoi, sur le fil principal.
#[tauri::command]
pub fn library_set(library: State<Library>, key: String, json: String) -> Result<(), String> {
    check_json(&key, &json)?;
    library.set(key, json);
    Ok(())
}

/// Plusieurs valeurs d'un coup, écrites aussitôt (reprise des données de l'ancien stockage).
#[tauri::command]
pub async fn library_set_many(library: State<'_, Library>, values: Values) -> Result<(), String> {
    for (key, json) in &values {
        check_json(key, json)?;
    }
    {
        let mut inner = library.lock();
        inner.values.extend(values);
        library.mark_changed(&mut inner);
    }
    library.save_now()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    name: String,
    /// Date de l'état sauvegardé, en millisecondes.
    modified: f64,
    size: u64,
    kind: BackupKind,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryInfo {
    path: String,
    exists: bool,
    backups: Vec<BackupInfo>,
    last_error: Option<String>,
}

#[tauri::command]
pub async fn library_info(library: State<'_, Library>) -> Result<LibraryInfo, String> {
    let dir = library.dir()?;
    let path = file_path(&dir);
    Ok(LibraryInfo {
        exists: path.exists(),
        path: path.to_string_lossy().into_owned(),
        backups: list_backups(&dir)
            .into_iter()
            .map(|backup| BackupInfo {
                modified: millis(backup.modified),
                size: backup.size,
                kind: backup.kind,
                name: backup.name,
            })
            .collect(),
        last_error: library.lock().last_error.clone(),
    })
}

#[tauri::command]
pub async fn library_restore(library: State<'_, Library>, name: String) -> Result<(), String> {
    let dir = library.dir()?;
    // Seul un nom de la liste est accepté : aucun autre fichier ne peut être lu par ce biais.
    let backup = list_backups(&dir)
        .into_iter()
        .find(|backup| backup.name == name)
        .ok_or("Cette sauvegarde n'existe plus")?;
    let text = fs::read_to_string(&backup.path).map_err(|error| format!("{name} : {error}"))?;
    let values = parse(&text).map_err(|error| format!("{name} : {error}"))?;
    library.replace(values, BEFORE_RESTORE)
}

fn main_window<R: Runtime>(app: &AppHandle<R>) -> Option<tauri::WebviewWindow<R>> {
    app.get_webview_window("main")
}

/// Demande où enregistrer, puis écrit l'état courant. Renvoie le chemin, ou rien si l'on annule.
#[tauri::command]
pub async fn library_export(
    app: AppHandle,
    library: State<'_, Library>,
) -> Result<Option<String>, String> {
    let now = SystemTime::now();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Exporter une sauvegarde de MetaMap")
        .set_file_name(format!("MetaMap-sauvegarde-{}.json", date_stamp(now)))
        .add_filter("Sauvegarde MetaMap", &["json"]);
    if let Some(window) = main_window(&app) {
        dialog = dialog.set_parent(&window);
    }
    let Some(choice) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let path = choice.into_path().map_err(|error| error.to_string())?;
    let snapshot = library.lock().values.clone();
    write_atomically(&path, serialize(&snapshot, now).as_bytes())
        .map_err(|error| format!("{} : {error}", path.display()))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Demande une sauvegarde, la vérifie, puis remplace les données. Renvoie le nom du fichier lu.
#[tauri::command]
pub async fn library_import(
    app: AppHandle,
    library: State<'_, Library>,
) -> Result<Option<String>, String> {
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Importer une sauvegarde de MetaMap")
        .add_filter("Sauvegarde MetaMap", &["json"]);
    if let Some(window) = main_window(&app) {
        dialog = dialog.set_parent(&window);
    }
    let Some(choice) = dialog.blocking_pick_file() else {
        return Ok(None);
    };
    let path = choice.into_path().map_err(|error| error.to_string())?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let text = fs::read_to_string(&path).map_err(|error| format!("{name} : {error}"))?;
    let values = parse(&text).map_err(|error| format!("{name} : {error}"))?;
    library.replace(values, BEFORE_IMPORT)?;
    Ok(Some(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("metamap-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn values(pairs: &[(&str, &str)]) -> Values {
        pairs
            .iter()
            .map(|(key, json)| (key.to_string(), json.to_string()))
            .collect()
    }

    const DAY: Duration = Duration::from_secs(86_400);

    #[test]
    fn utc_dates() {
        assert_eq!(utc_parts(UNIX_EPOCH), (1970, 1, 1, 0, 0, 0));
        assert_eq!(
            utc_parts(UNIX_EPOCH + Duration::from_secs(951_782_400)),
            (2000, 2, 29, 0, 0, 0)
        );
        assert_eq!(
            utc_parts(UNIX_EPOCH + Duration::from_secs(1_767_225_600 + 3_723)),
            (2026, 1, 1, 1, 2, 3)
        );
        assert_eq!(
            date_stamp(UNIX_EPOCH + Duration::from_secs(1_767_225_599)),
            "2025-12-31"
        );
    }

    #[test]
    fn round_trip_keeps_values() {
        let original = values(&[
            ("favorites", "[\"a/b.jpg\",\"c\\\"d.jpg\"]"),
            ("settings", "{\"theme\":\"dark\"}"),
        ]);
        let text = serialize(&original, UNIX_EPOCH + DAY);
        let read = parse(&text).unwrap();
        assert_eq!(
            read.get("favorites").map(String::as_str),
            Some("[\"a/b.jpg\",\"c\\\"d.jpg\"]")
        );
        assert_eq!(
            read.get("settings").map(String::as_str),
            Some("{\"theme\":\"dark\"}")
        );
    }

    #[test]
    fn rejects_other_files() {
        assert!(parse("{\"favorites\":[]}").is_err());
        assert!(parse("pas du json").is_err());
        assert!(parse("{\"format\":\"metamap-library\",\"version\":99,\"data\":{}}").is_err());
    }

    #[test]
    fn daily_backup_once_per_day_and_pruned() {
        let dir = temp_dir("daily");
        let start = UNIX_EPOCH + Duration::from_secs(1_767_225_600);
        // Premier enregistrement : aucun état précédent, donc aucune copie.
        write_state(&dir, &values(&[("v", "0")]), start).unwrap();
        assert!(list_backups(&dir).is_empty());
        for day in 1..=20u32 {
            let now = start + DAY * day;
            write_state(&dir, &values(&[("v", &day.to_string())]), now).unwrap();
            // Deuxième enregistrement du même jour : pas de nouvelle copie.
            write_state(
                &dir,
                &values(&[("v", &(day * 100).to_string())]),
                now + Duration::from_secs(60),
            )
            .unwrap();
        }
        let backups = list_backups(&dir);
        assert_eq!(backups.len(), DAILY_KEPT);
        assert!(
            backups
                .iter()
                .all(|backup| backup.kind == BackupKind::Daily)
        );
        // La copie du jour 20 contient l'état de la veille au soir.
        let newest = parse(&fs::read_to_string(&backups[0].path).unwrap()).unwrap();
        assert_eq!(newest.get("v").map(String::as_str), Some("1900"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn damaged_file_is_kept_aside_and_backup_recovered() {
        let dir = temp_dir("damaged");
        let start = UNIX_EPOCH + Duration::from_secs(1_767_225_600);
        write_state(&dir, &values(&[("favorites", "[\"x\"]")]), start).unwrap();
        write_state(
            &dir,
            &values(&[("favorites", "[\"x\",\"y\"]")]),
            start + DAY,
        )
        .unwrap();
        fs::write(file_path(&dir), "{\"format\":\"metamap-libr").unwrap();

        let (read, report, rewrite) = load_dir(&dir, start + DAY * 2);
        assert!(report.found && rewrite);
        assert_eq!(
            report.recovered_from.as_deref(),
            Some("bibliotheque-2026-01-02.json")
        );
        assert_eq!(read.get("favorites").map(String::as_str), Some("[\"x\"]"));
        let damaged = report.damaged_copy.unwrap();
        assert!(dir.join(&damaged).exists());
        assert!(!file_path(&dir).exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn missing_file_without_backup_is_empty() {
        let dir = temp_dir("empty");
        let (read, report, rewrite) = load_dir(&dir, UNIX_EPOCH);
        assert!(read.is_empty() && !report.found && !rewrite);
        assert!(report.damaged_copy.is_none());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn replace_copies_current_state_first() {
        let dir = temp_dir("replace");
        let library = Library::default();
        library.lock().dir = Some(dir.clone());
        library.set("favorites".into(), "[\"a\"]".into());
        library
            .replace(values(&[("favorites", "[\"b\"]")]), BEFORE_IMPORT)
            .unwrap();

        let current = parse(&fs::read_to_string(file_path(&dir)).unwrap()).unwrap();
        assert_eq!(
            current.get("favorites").map(String::as_str),
            Some("[\"b\"]")
        );
        let safety: Vec<_> = list_backups(&dir)
            .into_iter()
            .filter(|backup| backup.kind == BackupKind::BeforeImport)
            .collect();
        assert_eq!(safety.len(), 1);
        let previous = parse(&fs::read_to_string(&safety[0].path).unwrap()).unwrap();
        assert_eq!(
            previous.get("favorites").map(String::as_str),
            Some("[\"a\"]")
        );
        assert!(!library.lock().dirty);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn backup_names() {
        assert!(backup_kind("bibliotheque-2026-12-17.json") == Some(BackupKind::Daily));
        assert!(
            backup_kind("bibliotheque-2026-12-17-101500-avant-import.json")
                == Some(BackupKind::BeforeImport)
        );
        assert!(
            backup_kind("bibliotheque-2026-12-17-101500-avant-restauration.json")
                == Some(BackupKind::BeforeRestore)
        );
        assert!(backup_kind("bibliotheque-illisible-2026-12-17-101500.json").is_none());
        assert!(backup_kind("autre.json").is_none());
    }
}
