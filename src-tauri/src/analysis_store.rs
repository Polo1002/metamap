//! Résultats de l'analyse des photos, gardés d'une session à l'autre dans une base SQLite (celui
//! de macOS) : ~/Library/Application Support/<identifiant>/analyse.sqlite.
//!
//! Tout peut être refait à partir des photos : ce fichier n'entre ni dans les sauvegardes de la
//! bibliothèque ni dans les exports, et une base illisible est simplement recommencée.

use crate::analysis_search::{Index, Query, level};
use crate::vision::{Face, Findings, Label};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// À augmenter quand l'analyse change assez pour revoir toutes les photos.
const ANALYSIS_VERSION: i64 = 1;
/// À augmenter quand les tables changent.
const SCHEMA_VERSION: i64 = 1;
/// Une photo qui a fait tomber MetaMap ce nombre de fois n'est plus analysée.
const MAX_ATTEMPTS: i64 = 2;
/// Lectures de texte ratées au bout desquelles on n'insiste plus pour une photo.
const MAX_TEXT_FAILURES: i64 = 3;
const TEXT_SKIPPED: i64 = -1;
const MARK_BYTES: u64 = 64 * 1024;

/// Netteté en dessous de laquelle une photo peut être proposée comme floue ; l'interface choisit
/// ensuite son seuil, plus bas (src/lib/cleanup.ts).
const MAYBE_BLURRED: f32 = 14.0;
/// Visage assez net pour que la photo ne soit pas proposée, malgré un fond flou.
const CLEAR_FACE: f32 = 0.4;
/// Un peu douce mais réussie : pas proposée. Sous BLURRED, la note de beauté ne compte plus : elle
/// trouve jolies 4 photos sur 5 floutées exprès (essai `nettete_mesuree`, vision.rs).
const BLURRED: f32 = 8.0;
const NICE: f32 = 0.6;
/// Quelques lettres peuvent être lues par erreur ; au-delà, l'image est nette.
const READ_LETTERS: usize = 12;

const SCHEMA: &str = "
CREATE TABLE photos (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  modified INTEGER NOT NULL,
  -- 0 : à revoir, le texte n'a pas pu être lu.
  version INTEGER NOT NULL,
  -- -1 : texte pas demandé (réglage).
  text_failures INTEGER NOT NULL DEFAULT 0,
  mark BLOB NOT NULL,
  readable INTEGER NOT NULL,
  beauty REAL,
  utility INTEGER,
  sharpness REAL
);
CREATE INDEX photos_by_size ON photos(size);
CREATE TABLE contents (
  id INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  labels TEXT NOT NULL,
  faces TEXT NOT NULL,
  codes TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE TABLE prints (
  id INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  vector BLOB NOT NULL
);
CREATE TABLE attempts (path TEXT PRIMARY KEY, count INTEGER NOT NULL);
";

/// État d'un fichier : s'il n'a pas changé, l'analyse reste valable.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileState {
    pub size: i64,
    pub modified: i64,
}

/// Signature rapide du contenu : début, fin et taille du fichier. Elle retrouve une photo déplacée,
/// renommée ou copiée sans la relire en entier.
pub type Mark = [u8; 16];

pub fn mark_of(path: &Path) -> std::io::Result<Mark> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut hasher = Sha256::new();
    hasher.update(size.to_le_bytes());
    let mut buffer = Vec::new();
    (&mut file).take(MARK_BYTES).read_to_end(&mut buffer)?;
    hasher.update(&buffer);
    if size > MARK_BYTES {
        file.seek(SeekFrom::Start(
            size.saturating_sub(MARK_BYTES).max(MARK_BYTES),
        ))?;
        buffer.clear();
        file.take(MARK_BYTES).read_to_end(&mut buffer)?;
        hasher.update(&buffer);
    }
    let mut mark = Mark::default();
    mark.copy_from_slice(&hasher.finalize()[..16]);
    Ok(mark)
}

/// Empreinte rangée en entiers de 16 bits : moitié moins de place, sans différence mesurable.
fn pack(print: &[f32]) -> Vec<u8> {
    print
        .iter()
        .flat_map(|value| ((value.clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes())
        .collect()
}

pub struct Store {
    connection: Connection,
    path: PathBuf,
    version: i64,
    /// Faux : les photos vues sans lire leur texte sont complètes.
    text_wanted: bool,
    /// Pour chercher dans les résultats ; chargé à la première recherche.
    index: Option<Index>,
}

/// Ce que l'analyse sait d'une photo (panneau d'informations).
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Details {
    /// Mots d'Apple assez sûrs, en anglais, du plus sûr au moins sûr.
    pub labels: Vec<String>,
    pub text: String,
    pub codes: Vec<String>,
}

/// Fichier à trier, et son état quand il a été vu : modifié depuis, il n'est plus concerné.
#[derive(Debug, PartialEq, Serialize)]
pub struct SortedFile {
    pub path: String,
    pub size: i64,
    pub modified: i64,
    pub sharpness: f32,
}

#[derive(Debug, Default, Serialize)]
pub struct ToSort {
    /// Peut-être floues, de la plus floue à la moins floue.
    pub blurry: Vec<SortedFile>,
    pub unreadable: Vec<SortedFile>,
    /// Reçus, notes, captures : images « utilitaires » selon macOS.
    pub documents: Vec<SortedFile>,
}

fn from_json<T: serde::de::DeserializeOwned>(json: &str) -> Vec<T> {
    serde_json::from_str(json).unwrap_or_default()
}

impl Store {
    /// Ouvre la base ; si elle est abîmée ou d'un autre format, en commence une neuve.
    /// `engine` : version de Vision sur ce Mac.
    pub fn open(path: &Path, engine: i64) -> rusqlite::Result<Self> {
        let connection = match Self::connect(path) {
            Ok(connection) => connection,
            Err(error) if is_damaged(&error) => {
                remove_files(path);
                Self::connect(path)?
            }
            Err(error) => return Err(error),
        };
        Ok(Self {
            connection,
            path: path.to_path_buf(),
            version: ANALYSIS_VERSION * 1000 + engine,
            text_wanted: true,
            index: None,
        })
    }

    pub fn want_text(&mut self, wanted: bool) {
        self.text_wanted = wanted;
    }

    /// Plus petite valeur de `text_failures` d'une photo entièrement vue.
    fn complete_from(&self) -> i64 {
        if self.text_wanted { 0 } else { TEXT_SKIPPED }
    }

    /// Photos qui répondent à chaque recherche, de la plus belle à la moins belle.
    pub fn find(&mut self, queries: &[Query]) -> rusqlite::Result<Vec<Vec<String>>> {
        if self.index.is_none() {
            self.index = Some(self.read_index()?);
        }
        let index = self.index.get_or_insert_default();
        Ok(queries.iter().map(|query| index.find(query)).collect())
    }

    fn read_index(&self) -> rusqlite::Result<Index> {
        let mut index = Index::default();
        let mut statement = self.connection.prepare(
            "SELECT path, labels, text, codes, faces, beauty FROM photos JOIN contents USING (id)",
        )?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let text = |column: usize| row.get_ref(column)?.as_str().map_err(rusqlite::Error::from);
            index.put(
                text(0)?,
                &from_json::<Label>(text(1)?),
                text(2)?,
                &from_json::<String>(text(3)?),
                &from_json::<Face>(text(4)?),
                row.get(5)?,
            );
        }
        Ok(index)
    }

    pub fn details(&self, path: &str) -> rusqlite::Result<Option<Details>> {
        self.connection
            .prepare(
                "SELECT labels, text, codes FROM photos JOIN contents USING (id) WHERE path = ?1",
            )?
            .query_row([path], |row| {
                let labels: String = row.get(0)?;
                let codes: String = row.get(2)?;
                Ok(Details {
                    labels: from_json::<Label>(&labels)
                        .into_iter()
                        .filter(|label| level(label) > 0)
                        .map(|label| label.name)
                        .collect(),
                    text: row.get(1)?,
                    codes: from_json(&codes),
                })
            })
            .optional()
    }

    fn connect(path: &Path) -> rusqlite::Result<Connection> {
        let connection = Connection::open(path)?;
        connection.busy_timeout(std::time::Duration::from_secs(5))?;
        connection.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;",
        )?;
        let schema: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if schema != SCHEMA_VERSION {
            connection.execute_batch(&format!(
                "BEGIN; DROP TABLE IF EXISTS prints; DROP TABLE IF EXISTS contents;
                 DROP TABLE IF EXISTS photos; DROP TABLE IF EXISTS attempts;
                 {SCHEMA} PRAGMA user_version = {SCHEMA_VERSION}; COMMIT;"
            ))?;
        }
        Ok(connection)
    }

    /// Photos déjà vues par cette version de l'analyse, et l'état de leur fichier à ce moment-là.
    pub fn known(&self) -> rusqlite::Result<HashMap<String, FileState>> {
        self.connection
            .prepare(
                "SELECT path, size, modified FROM photos WHERE version = ?1 AND text_failures >= ?2",
            )?
            .query_map([self.version, self.complete_from()], |row| {
                Ok((
                    row.get(0)?,
                    FileState {
                        size: row.get(1)?,
                        modified: row.get(2)?,
                    },
                ))
            })?
            .collect()
    }

    pub fn is_fresh(&self, path: &str, state: FileState) -> rusqlite::Result<bool> {
        self.connection
            .prepare(
                "SELECT 1 FROM photos WHERE path = ?1 AND size = ?2 AND modified = ?3 AND version = ?4
                 AND text_failures >= ?5",
            )?
            .exists(params![path, state.size, state.modified, self.version, self.complete_from()])
    }

    /// Un autre fichier analysé fait-il la même taille ? Sinon, inutile de calculer la signature.
    pub fn has_size(&self, size: i64) -> rusqlite::Result<bool> {
        self.connection
            .prepare("SELECT 1 FROM photos WHERE size = ?1 AND version = ?2")?
            .exists(params![size, self.version])
    }

    /// Reprend l'analyse du même contenu vu à un autre endroit : photo déplacée, renommée, copiée,
    /// ou dont seule la date a changé. Rend vrai si c'est fait.
    pub fn adopt(&mut self, path: &str, state: FileState, mark: &Mark) -> rusqlite::Result<bool> {
        let (version, complete_from) = (self.version, self.complete_from());
        let transaction = self.connection.transaction()?;
        let twin: Option<(i64, String)> = transaction
            .query_row(
                "SELECT id, path FROM photos WHERE size = ?1 AND mark = ?2 AND version = ?3
                 AND text_failures >= ?5 ORDER BY path = ?4 DESC LIMIT 1",
                params![state.size, mark.as_slice(), version, path, complete_from],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((id, old_path)) = twin else {
            return Ok(false);
        };
        let moved = old_path != path
            && matches!(fs::symlink_metadata(&old_path), Err(error) if error.kind() == ErrorKind::NotFound);
        if old_path == path || moved {
            transaction.execute(
                "DELETE FROM photos WHERE path = ?1 AND id <> ?2",
                params![path, id],
            )?;
            transaction.execute(
                "UPDATE photos SET path = ?1, modified = ?2 WHERE id = ?3",
                params![path, state.modified, id],
            )?;
        } else {
            transaction.execute("DELETE FROM photos WHERE path = ?1", [path])?;
            transaction.execute(
                "INSERT INTO photos (path, size, modified, version, text_failures, mark, readable, beauty, utility, sharpness)
                 SELECT ?1, size, ?2, version, text_failures, mark, readable, beauty, utility, sharpness
                 FROM photos WHERE id = ?3",
                params![path, state.modified, id],
            )?;
            let copy = transaction.last_insert_rowid();
            transaction.execute(
                "INSERT INTO contents SELECT ?1, labels, faces, codes, text FROM contents WHERE id = ?2",
                params![copy, id],
            )?;
            transaction.execute(
                "INSERT INTO prints SELECT ?1, vector FROM prints WHERE id = ?2",
                params![copy, id],
            )?;
        }
        transaction.commit()?;
        if let Some(index) = &mut self.index {
            index.follow(&old_path, path, moved);
        }
        Ok(true)
    }

    /// Range ce qui a été trouvé ; `None` : fichier que macOS ne sait pas ouvrir. Rend faux si le
    /// texte n'a pas pu être lu : le reste est gardé, et la photo sera revue au prochain passage.
    pub fn save(
        &mut self,
        path: &str,
        state: FileState,
        mark: &Mark,
        found: Option<&Findings>,
    ) -> rusqlite::Result<bool> {
        let json = |value: serde_json::Result<String>| value.unwrap_or_else(|_| "[]".into());
        let transaction = self.connection.transaction()?;
        let text_failures = if found.is_some_and(|found| found.text_skipped) {
            TEXT_SKIPPED
        } else if found.is_some_and(|found| found.text.is_none()) {
            let before: Option<i64> = transaction
                .query_row(
                    "SELECT text_failures FROM photos WHERE path = ?1 AND mark = ?2",
                    params![path, mark.as_slice()],
                    |row| row.get(0),
                )
                .optional()?;
            before.unwrap_or(0).max(0) + 1
        } else {
            0
        };
        let complete = text_failures <= 0 || text_failures >= MAX_TEXT_FAILURES;
        transaction.execute("DELETE FROM photos WHERE path = ?1", [path])?;
        transaction.execute("DELETE FROM attempts WHERE path = ?1", [path])?;
        transaction.execute(
            "INSERT INTO photos (path, size, modified, version, mark, readable, beauty, utility, sharpness, text_failures)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                path,
                state.size,
                state.modified,
                if complete { self.version } else { 0 },
                mark.as_slice(),
                found.is_some(),
                found.and_then(|found| found.beauty),
                found.and_then(|found| found.utility),
                found.map(|found| found.sharpness),
                text_failures,
            ],
        )?;
        if let Some(found) = found {
            let id = transaction.last_insert_rowid();
            transaction.execute(
                "INSERT INTO contents (id, labels, faces, codes, text) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    id,
                    json(serde_json::to_string(&found.labels)),
                    json(serde_json::to_string(&found.faces)),
                    json(serde_json::to_string(&found.codes)),
                    found.text.as_deref().unwrap_or_default(),
                ],
            )?;
            if !found.print.is_empty() {
                transaction.execute(
                    "INSERT INTO prints (id, vector) VALUES (?1, ?2)",
                    params![id, pack(&found.print)],
                )?;
            }
        }
        transaction.commit()?;
        if let Some(index) = &mut self.index {
            match found {
                Some(found) => index.put_findings(path, found),
                None => index.remove(path),
            }
        }
        Ok(complete)
    }

    /// À appeler juste avant d'analyser : si MetaMap tombe pendant ce travail, la trace reste.
    /// Rend faux si cette photo l'a déjà fait tomber trop souvent.
    pub fn begin(&self, path: &str) -> rusqlite::Result<bool> {
        let count: i64 = self
            .connection
            .prepare("SELECT count FROM attempts WHERE path = ?1")?
            .query_row([path], |row| row.get(0))
            .optional()?
            .unwrap_or(0);
        if count >= MAX_ATTEMPTS {
            return Ok(false);
        }
        self.connection
            .prepare(
                "INSERT INTO attempts (path, count) VALUES (?1, 1)
                 ON CONFLICT(path) DO UPDATE SET count = count + 1",
            )?
            .execute([path])?;
        Ok(true)
    }

    /// Travail abandonné sans accident (Vision indisponible, analyse mise en pause).
    pub fn cancel(&self, path: &str) -> rusqlite::Result<()> {
        self.connection
            .prepare("UPDATE attempts SET count = count - 1 WHERE path = ?1 AND count > 0")?
            .execute([path])?;
        Ok(())
    }

    /// Fermeture normale : les analyses en cours ne sont pas des accidents.
    pub fn close_attempts(&self) -> rusqlite::Result<()> {
        self.connection.execute(
            "DELETE FROM attempts WHERE count < ?1",
            params![MAX_ATTEMPTS],
        )?;
        Ok(())
    }

    /// Oublie les photos qui n'existent plus, dans les dossiers présents à cet instant. Un disque
    /// débranché ne fait rien perdre : son dossier n'est pas là, donc rien n'est jugé absent.
    pub fn forget_missing(
        &mut self,
        listed: &HashSet<String>,
        roots: &[PathBuf],
    ) -> rusqlite::Result<usize> {
        let present: Vec<&PathBuf> = roots.iter().filter(|root| root.is_dir()).collect();
        let paths: Vec<String> = self
            .connection
            .prepare("SELECT path FROM photos")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let missing: Vec<String> = paths
            .into_iter()
            .filter(|path| !listed.contains(path))
            .filter(|path| present.iter().any(|root| Path::new(path).starts_with(root)))
            .filter(|path| {
                matches!(fs::symlink_metadata(path), Err(error) if error.kind() == ErrorKind::NotFound)
            })
            .collect();
        // Le dossier a pu être débranché pendant la vérification.
        if present.iter().any(|root| !root.is_dir()) {
            return Ok(0);
        }
        self.remove(&missing)?;
        Ok(missing.len())
    }

    /// Oublie tout ce qui est dans ces dossiers (réglage « ne pas analyser »).
    pub fn forget_under(&mut self, folders: &[PathBuf]) -> rusqlite::Result<usize> {
        let paths: Vec<String> = self
            .connection
            .prepare("SELECT path FROM photos UNION SELECT path FROM attempts")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let gone: Vec<String> = paths
            .into_iter()
            .filter(|path| folders.iter().any(|dir| Path::new(path).starts_with(dir)))
            .collect();
        self.remove(&gone)?;
        Ok(gone.len())
    }

    /// Redonne leur chance aux fichiers que macOS n'a pas su ouvrir.
    pub fn retry_unreadable(&mut self) -> rusqlite::Result<usize> {
        let paths: Vec<String> = self
            .connection
            .prepare("SELECT path FROM photos WHERE readable = 0")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        self.remove(&paths)?;
        Ok(paths.len())
    }

    fn remove(&mut self, paths: &[String]) -> rusqlite::Result<()> {
        let transaction = self.connection.transaction()?;
        for path in paths {
            transaction.execute("DELETE FROM photos WHERE path = ?1", [path])?;
            transaction.execute("DELETE FROM attempts WHERE path = ?1", [path])?;
        }
        transaction.commit()?;
        if let Some(index) = &mut self.index {
            paths.iter().for_each(|path| index.remove(path));
        }
        Ok(())
    }

    /// Fichiers à trier : illisibles, peut-être flous, documents.
    pub fn to_sort(&self) -> rusqlite::Result<ToSort> {
        let mut found = ToSort::default();
        let mut statement = self.connection.prepare(
            "SELECT path, size, modified, readable, sharpness, beauty, utility, faces, text
             FROM photos LEFT JOIN contents USING (id)
             WHERE readable = 0 OR utility = 1 OR sharpness < ?1",
        )?;
        let mut rows = statement.query([MAYBE_BLURRED])?;
        while let Some(row) = rows.next()? {
            let file = SortedFile {
                path: row.get(0)?,
                size: row.get(1)?,
                modified: row.get(2)?,
                sharpness: row.get::<_, Option<f32>>(4)?.unwrap_or_default(),
            };
            if !row.get::<_, bool>(3)? {
                found.unreadable.push(file);
            } else if row.get::<_, Option<bool>>(6)? == Some(true) {
                found.documents.push(file);
            } else {
                let faces: Vec<Face> =
                    from_json(&row.get::<_, Option<String>>(7)?.unwrap_or_default());
                let letters = row
                    .get::<_, Option<String>>(8)?
                    .unwrap_or_default()
                    .chars()
                    .filter(|letter| letter.is_alphanumeric())
                    .count();
                let beauty: Option<f32> = row.get(5)?;
                if letters < READ_LETTERS
                    && (file.sharpness < BLURRED || beauty.is_none_or(|beauty| beauty < NICE))
                    && !faces.iter().any(|face| face.quality >= CLEAR_FACE)
                {
                    found.blurry.push(file);
                }
            }
        }
        found
            .blurry
            .sort_by(|a, b| a.sharpness.total_cmp(&b.sharpness));
        Ok(found)
    }

    /// Place occupée sur le disque.
    pub fn bytes(&self) -> u64 {
        files_of(&self.path)
            .iter()
            .filter_map(|path| fs::metadata(path).ok())
            .map(|metadata| metadata.len())
            .sum()
    }

    /// (photos analysées, fichiers illisibles)
    pub fn counts(&self) -> rusqlite::Result<(i64, i64)> {
        self.connection.query_row(
            "SELECT count(*), count(*) FILTER (WHERE readable = 0) FROM photos",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
    }

    /// Efface toute l'analyse, fichiers compris.
    pub fn erase(self) -> std::io::Result<()> {
        let path = self.path.clone();
        drop(self);
        remove_files(&path);
        if files_of(&path).iter().any(|path| path.exists()) {
            return Err(std::io::Error::other("la base est encore là"));
        }
        Ok(())
    }
}

fn files_of(path: &Path) -> [PathBuf; 3] {
    ["", "-wal", "-shm"].map(|suffix| {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        PathBuf::from(name)
    })
}

fn remove_files(path: &Path) {
    for file in files_of(path) {
        let _ = fs::remove_file(file);
    }
}

fn is_damaged(error: &rusqlite::Error) -> bool {
    matches!(
        error.sqlite_error_code(),
        Some(rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vision::{Face, Label};

    struct Bench(PathBuf);

    impl Bench {
        fn new(name: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("metamap-analyse-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(dir.join("photos")).unwrap();
            Self(dir)
        }
        fn store(&self) -> Store {
            Store::open(&self.0.join("analyse.sqlite"), 21).unwrap()
        }
        fn photo(&self, name: &str, content: &[u8]) -> (String, FileState, Mark) {
            let path = self.0.join("photos").join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, content).unwrap();
            let state = FileState {
                size: content.len() as i64,
                modified: 1000,
            };
            (
                path.to_string_lossy().into_owned(),
                state,
                mark_of(&path).unwrap(),
            )
        }
    }

    impl Drop for Bench {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn found(text: &str) -> Findings {
        Findings {
            labels: vec![Label {
                name: "dog".into(),
                confidence: 0.9,
                trust: 2,
            }],
            text: Some(text.into()),
            text_skipped: false,
            codes: vec!["https://exemple.fr".into()],
            faces: vec![Face {
                x: 0.1,
                y: 0.2,
                width: 0.3,
                height: 0.4,
                quality: 0.5,
            }],
            beauty: Some(0.25),
            utility: Some(false),
            sharpness: 12.0,
            print: vec![0.6, -0.8],
        }
    }

    fn text_of(store: &Store, path: &str) -> Option<String> {
        store
            .connection
            .query_row(
                "SELECT text FROM contents JOIN photos USING (id) WHERE path = ?1",
                [path],
                |row| row.get(0),
            )
            .optional()
            .unwrap()
    }

    fn rows(store: &Store, table: &str) -> i64 {
        store
            .connection
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    }

    #[test]
    fn les_resultats_restent_apres_un_redemarrage_et_un_fichier_modifie_est_a_revoir() {
        let bench = Bench::new("garder");
        let (path, state, mark) = bench.photo("a.jpg", b"aaaa");
        let mut store = bench.store();
        store
            .save(&path, state, &mark, Some(&found("Bonjour")))
            .unwrap();
        drop(store);
        let store = bench.store();
        assert!(store.is_fresh(&path, state).unwrap());
        assert_eq!(
            store.known().unwrap(),
            HashMap::from([(path.clone(), state)])
        );
        assert_eq!(text_of(&store, &path).as_deref(), Some("Bonjour"));
        assert!(
            !store
                .is_fresh(
                    &path,
                    FileState {
                        modified: 2000,
                        ..state
                    }
                )
                .unwrap()
        );
        // Un macOS qui voit autrement : tout est à revoir.
        let newer = Store::open(&bench.0.join("analyse.sqlite"), 31).unwrap();
        assert!(newer.known().unwrap().is_empty());
    }

    #[test]
    fn revoir_une_photo_remplace_ses_anciens_resultats() {
        let bench = Bench::new("remplacer");
        let (path, state, mark) = bench.photo("a.jpg", b"aaaa");
        let mut store = bench.store();
        store.save(&path, state, &mark, Some(&found("un"))).unwrap();
        store
            .save(&path, state, &mark, Some(&found("deux")))
            .unwrap();
        assert_eq!(text_of(&store, &path).as_deref(), Some("deux"));
        store.save(&path, state, &mark, None).unwrap();
        assert_eq!(
            (
                store.counts().unwrap(),
                rows(&store, "contents"),
                rows(&store, "prints")
            ),
            ((1, 1), 0, 0)
        );
    }

    #[test]
    fn une_photo_deplacee_garde_son_analyse_et_une_copie_la_reprend() {
        let bench = Bench::new("deplacer");
        let (old, state, mark) = bench.photo("a.jpg", b"aaaa");
        let mut store = bench.store();
        store
            .save(&old, state, &mark, Some(&found("Bruges")))
            .unwrap();

        let (new, moved_state, moved_mark) = bench.photo("2026/b.jpg", b"aaaa");
        fs::remove_file(&old).unwrap();
        assert!(store.has_size(moved_state.size).unwrap());
        assert!(store.adopt(&new, moved_state, &moved_mark).unwrap());
        assert_eq!(
            (text_of(&store, &new).as_deref(), text_of(&store, &old)),
            (Some("Bruges"), None)
        );

        let (copy, copy_state, copy_mark) = bench.photo("copie.jpg", b"aaaa");
        assert!(store.adopt(&copy, copy_state, &copy_mark).unwrap());
        assert_eq!(
            (
                rows(&store, "photos"),
                rows(&store, "contents"),
                rows(&store, "prints")
            ),
            (2, 2, 2)
        );
        assert_eq!(text_of(&store, &new).as_deref(), Some("Bruges"));

        // Même taille, autre contenu : rien à reprendre.
        let (other, other_state, other_mark) = bench.photo("c.jpg", b"bbbb");
        assert!(!store.adopt(&other, other_state, &other_mark).unwrap());
        // Seule la date change : la même analyse, à jour.
        let later = FileState {
            modified: 5000,
            ..copy_state
        };
        assert!(
            store.adopt(&copy, later, &copy_mark).unwrap() && store.is_fresh(&copy, later).unwrap()
        );
        assert_eq!(rows(&store, "photos"), 2);
    }

    #[test]
    fn un_texte_illisible_est_redemande_trois_fois_sans_perdre_le_reste() {
        let bench = Bench::new("texte");
        let (path, state, mark) = bench.photo("a.jpg", b"aaaa");
        let mut store = bench.store();
        let partial = Findings {
            text: None,
            ..found("")
        };
        for _ in 1..MAX_TEXT_FAILURES {
            assert!(!store.save(&path, state, &mark, Some(&partial)).unwrap());
            assert!(!store.is_fresh(&path, state).unwrap() && store.known().unwrap().is_empty());
            assert_eq!((rows(&store, "contents"), rows(&store, "prints")), (1, 1));
        }
        assert!(store.save(&path, state, &mark, Some(&partial)).unwrap());
        assert!(store.is_fresh(&path, state).unwrap());
        // Un essai réussi efface l'ardoise.
        assert!(store.save(&path, state, &mark, Some(&found("lu"))).unwrap());
        assert!(!store.save(&path, state, &mark, Some(&partial)).unwrap());
    }

    #[test]
    fn un_texte_pas_demande_suffit_tant_que_le_reglage_ne_change_pas() {
        let bench = Bench::new("sans-texte");
        let (path, state, mark) = bench.photo("a.jpg", b"aaaa");
        let mut store = bench.store();
        store.want_text(false);
        let partial = Findings {
            text: None,
            text_skipped: true,
            ..found("")
        };
        assert!(store.save(&path, state, &mark, Some(&partial)).unwrap());
        assert!(store.is_fresh(&path, state).unwrap() && store.known().unwrap().len() == 1);
        // La copie suit le même régime que l'original.
        let (copy, copy_state, copy_mark) = bench.photo("b.jpg", b"aaaa");
        assert!(store.adopt(&copy, copy_state, &copy_mark).unwrap());
        store.want_text(true);
        assert!(store.known().unwrap().is_empty() && !store.is_fresh(&copy, state).unwrap());
        assert!(!store.adopt(&copy, copy_state, &copy_mark).unwrap());
        assert!(store.save(&path, state, &mark, Some(&found("lu"))).unwrap());
        store.want_text(false);
        assert_eq!(store.known().unwrap().len(), 2);
    }

    #[test]
    fn les_fichiers_a_trier_sont_les_illisibles_les_flous_et_les_documents() {
        let bench = Bench::new("trier");
        let mut store = bench.store();
        let mut put = |name: &str, found: Option<Findings>| {
            let (path, state, mark) = bench.photo(name, name.as_bytes());
            store.save(&path, state, &mark, found.as_ref()).unwrap();
        };
        let blurred = |sharpness: f32| Findings {
            sharpness,
            faces: Vec::new(),
            ..found("")
        };
        put("nette.jpg", Some(blurred(60.0)));
        put("un peu floue.jpg", Some(blurred(6.0)));
        put("floue.jpg", Some(blurred(2.0)));
        put("illisible.jpg", None);
        put(
            "portrait.jpg",
            Some(Findings {
                faces: vec![Face {
                    quality: 0.6,
                    ..found("").faces[0].clone()
                }],
                ..blurred(2.0)
            }),
        );
        put(
            "belle.jpg",
            Some(Findings {
                beauty: Some(0.7),
                ..blurred(10.0)
            }),
        );
        put(
            "belle mais floue.jpg",
            Some(Findings {
                beauty: Some(0.7),
                ..blurred(3.0)
            }),
        );
        put(
            "panneau.jpg",
            Some(Findings {
                text: Some("Boulangerie du marché".into()),
                ..blurred(2.0)
            }),
        );
        put(
            "reçu.jpg",
            Some(Findings {
                utility: Some(true),
                ..blurred(2.0)
            }),
        );
        let names = |files: &[SortedFile]| -> Vec<String> {
            files
                .iter()
                .map(|file| file.path.rsplit('/').next().unwrap().to_string())
                .collect()
        };
        let sorted = store.to_sort().unwrap();
        assert_eq!(
            names(&sorted.blurry),
            ["floue.jpg", "belle mais floue.jpg", "un peu floue.jpg"]
        );
        assert_eq!(names(&sorted.unreadable), ["illisible.jpg"]);
        assert_eq!(names(&sorted.documents), ["reçu.jpg"]);

        assert_eq!(store.retry_unreadable().unwrap(), 1);
        assert!(store.to_sort().unwrap().unreadable.is_empty());
        assert_eq!(store.counts().unwrap(), (8, 0));
        let folder = bench.0.join("photos");
        assert_eq!(store.forget_under(&[bench.0.join("phot")]).unwrap(), 0);
        assert_eq!(store.forget_under(&[folder]).unwrap(), 8);
        assert_eq!(store.counts().unwrap(), (0, 0));
    }

    #[test]
    fn la_recherche_suit_ce_qui_change() {
        let bench = Bench::new("recherche");
        let (path, state, mark) = bench.photo("a.jpg", b"aaaa");
        let mut store = bench.store();
        store
            .save(&path, state, &mark, Some(&found("Rue des Tilleuls")))
            .unwrap();
        let look = |store: &mut Store| {
            let text = Query {
                text: "tilleul".into(),
                ..Query::default()
            };
            store.find(&[text, Query::default()]).unwrap()
        };
        // Lue dans la base, puis tenue à jour en mémoire.
        assert_eq!(look(&mut store), [vec![path.clone()], vec![]]);
        let (other, other_state, other_mark) = bench.photo("b.jpg", b"bbbb");
        store
            .save(&other, other_state, &other_mark, Some(&found("tilleul")))
            .unwrap();
        assert_eq!(look(&mut store)[0], [path.clone(), other.clone()]);
        let moved = bench.0.join("photos/c.jpg");
        fs::rename(&path, &moved).unwrap();
        let moved = moved.to_string_lossy().into_owned();
        assert!(store.adopt(&moved, state, &mark).unwrap());
        assert_eq!(look(&mut store)[0], [other.clone(), moved.clone()]);
        fs::remove_file(&other).unwrap();
        store
            .forget_missing(&HashSet::new(), std::slice::from_ref(&bench.0))
            .unwrap();
        assert_eq!(look(&mut store)[0], std::slice::from_ref(&moved));
        // La base rouverte dit la même chose.
        drop(store);
        let mut store = bench.store();
        assert_eq!(look(&mut store)[0], std::slice::from_ref(&moved));
        assert_eq!(
            store.details(&moved).unwrap().unwrap().text,
            "Rue des Tilleuls"
        );
        assert_eq!(store.details(&other).unwrap(), None);
        store.save(&moved, state, &mark, None).unwrap();
        assert!(look(&mut store)[0].is_empty());
    }

    /// `cargo test --release --lib grande_base -- --ignored --nocapture`
    #[test]
    #[ignore = "mesure"]
    fn grande_base() {
        let bench = Bench::new("grande");
        let mut store = bench.store();
        let label = |name: String| Label {
            name,
            confidence: 0.6,
            trust: 2,
        };
        let labels: Vec<Vec<Label>> = (0..50)
            .map(|kind| {
                (0..12)
                    .map(|n| label(format!("mot{}", (kind * 7 + n * 13) % 400)))
                    .collect()
            })
            .collect();
        store.connection.execute_batch("BEGIN").unwrap();
        for id in 0..77_000_i64 {
            store
                .connection
                .execute(
                    "INSERT INTO photos (id, path, size, modified, version, mark, readable, beauty) VALUES (?1, ?2, 1, 1, 1, x'00', 1, 0.5)",
                    params![id, format!("/Users/exemple/Images/2024/2024-07/IMG_{id}.HEIC")],
                )
                .unwrap();
            let text = if id % 4 == 0 {
                "Boulangerie du marché ouverte le dimanche matin de 7 h à 13 h ".repeat(5)
            } else {
                String::new()
            };
            store
                .connection
                .execute(
                    "INSERT INTO contents (id, labels, faces, codes, text) VALUES (?1, ?2, '[]', '[]', ?3)",
                    params![id, serde_json::to_string(&labels[(id % 50) as usize]).unwrap(), text],
                )
                .unwrap();
        }
        store.connection.execute_batch("COMMIT").unwrap();
        let ask = |store: &mut Store, name: &str, query: Query| {
            let start = std::time::Instant::now();
            let count = store.find(&[query]).unwrap()[0].len();
            println!("{name} : {count} photos en {:?}", start.elapsed());
        };
        ask(&mut store, "première recherche", Query::default());
        ask(
            &mut store,
            "contenu",
            Query {
                labels: vec!["mot13".into()],
                ..Query::default()
            },
        );
        ask(
            &mut store,
            "texte trouvé",
            Query {
                text: "dimanche".into(),
                ..Query::default()
            },
        );
        ask(
            &mut store,
            "texte absent",
            Query {
                text: "introuvable".into(),
                ..Query::default()
            },
        );
    }

    #[test]
    fn la_signature_voit_un_changement_au_debut_ou_a_la_fin() {
        let bench = Bench::new("signature");
        let mut content = vec![7u8; 200_000];
        let whole = bench.photo("a.raw", &content).2;
        assert_eq!(bench.photo("b.raw", &content).2, whole);
        content[199_999] = 8;
        assert_ne!(bench.photo("c.raw", &content).2, whole);
        content[199_999] = 7;
        content[3] = 8;
        assert_ne!(bench.photo("d.raw", &content).2, whole);
    }

    #[test]
    fn une_photo_effacee_est_oubliee_mais_pas_celles_d_un_disque_debranche() {
        let bench = Bench::new("oublier");
        let mut store = bench.store();
        let (kept, state, mark) = bench.photo("a.jpg", b"aaaa");
        let (gone, _, _) = bench.photo("b.jpg", b"bbbb");
        for path in [
            kept.as_str(),
            gone.as_str(),
            "/Volumes/Absent-metamap/c.jpg",
        ] {
            store.save(path, state, &mark, Some(&found("x"))).unwrap();
        }
        fs::remove_file(&gone).unwrap();
        let roots = [
            bench.0.join("photos"),
            PathBuf::from("/Volumes/Absent-metamap"),
        ];
        assert_eq!(
            store
                .forget_missing(&HashSet::from([kept.clone()]), &roots)
                .unwrap(),
            1
        );
        let known = store.known().unwrap();
        assert!(known.contains_key(&kept) && known.contains_key("/Volumes/Absent-metamap/c.jpg"));
        assert_eq!(rows(&store, "contents"), 2);
    }

    #[test]
    fn une_photo_qui_fait_tomber_l_application_est_laissee_de_cote() {
        let bench = Bench::new("accident");
        assert!(bench.store().begin("/x.jpg").unwrap());
        assert!(bench.store().begin("/x.jpg").unwrap());
        assert!(!bench.store().begin("/x.jpg").unwrap());
        // Une fermeture normale ou un abandon ne comptent pas.
        let store = bench.store();
        assert!(store.begin("/y.jpg").unwrap());
        store.cancel("/y.jpg").unwrap();
        assert!(store.begin("/y.jpg").unwrap());
        store.close_attempts().unwrap();
        assert!(store.begin("/y.jpg").unwrap() && store.begin("/y.jpg").unwrap());
        assert!(!store.begin("/x.jpg").unwrap());
    }

    #[test]
    fn une_base_abimee_est_recommencee_et_effacer_ne_laisse_rien() {
        let bench = Bench::new("abimee");
        let file = bench.0.join("analyse.sqlite");
        fs::write(&file, vec![b'x'; 5000]).unwrap();
        let mut store = bench.store();
        assert_eq!(store.counts().unwrap(), (0, 0));
        store
            .save(
                "/a.jpg",
                FileState {
                    size: 1,
                    modified: 1,
                },
                &Mark::default(),
                Some(&found("secret")),
            )
            .unwrap();
        assert!(store.bytes() > 0);
        store.erase().unwrap();
        assert!(files_of(&file).iter().all(|path| !path.exists()));
    }

    #[test]
    fn l_empreinte_rangee_garde_sa_precision() {
        let bytes = pack(&[0.6, -0.8, 0.0]);
        let back: Vec<f32> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| f32::from(i16::from_le_bytes(*pair)) / 32767.0)
            .collect();
        assert!((back[0] - 0.6).abs() < 1e-4 && (back[1] + 0.8).abs() < 1e-4 && back[2] == 0.0);
    }
}
