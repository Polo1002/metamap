//! Analyse des photos en arrière-plan : ce qu'elles montrent, le texte qu'on y lit, leur empreinte
//! de ressemblance, leur note de beauté. Tout se passe sur ce Mac, avec les outils de macOS.
//!
//! Elle avance avec la préparation des vignettes (thumbnails.rs) : la photo n'est ouverte qu'une
//! fois pour les deux. Les photos sont seulement lues ; les résultats sont dans analysis_store.rs.

use crate::analysis_search::Query;
use crate::analysis_store::{Details, FileState, Mark, Store, ToSort, mark_of};
use crate::files::modified_ms;
use crate::vision::{self, Findings};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Manager, Runtime, State};

/// Échecs de suite au-delà desquels on considère que Vision ne marche pas sur ce Mac.
const MAX_FAILURES: u32 = 20;

/// Rythme choisi dans les Réglages.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Pace {
    /// Une photo à la fois, tout en bas de la liste des priorités.
    Discreet,
    #[default]
    Normal,
    /// Deux fois plus de photos à la fois : pour laisser le Mac travailler seul.
    Fast,
}

/// Réglages de l'analyse, envoyés avec chaque liste (prepare_thumbnails).
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub enabled: bool,
    /// Lire le texte des photos.
    pub text: bool,
    /// Continuer sur batterie (jamais en mode économie d'énergie).
    pub on_battery: bool,
    pub pace: Pace,
}

#[derive(Default)]
pub struct Analysis {
    store: Mutex<Option<Store>>,
    enabled: AtomicBool,
    /// Texte à ne pas lire (réglage).
    without_text: AtomicBool,
    /// Change quand on efface des dossiers : une photo commencée avant n'est pas enregistrée après.
    epoch: AtomicU64,
    /// Vision a échoué tant de fois de suite.
    failures: AtomicU32,
    /// Les résultats n'ont pas pu être écrits (disque plein, par exemple).
    unwritable: AtomicBool,
}

/// Où en est une photo après son passage.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Analysée, ou déjà connue.
    Done,
    /// Pas possible cette fois : à refaire plus tard.
    Later,
}

/// Photo à analyser : état du fichier au moment de l'ouvrir.
#[derive(Debug)]
pub struct Task {
    path: String,
    state: FileState,
    mark: Mark,
    epoch: u64,
}

pub enum Claim {
    Settled(Outcome),
    Todo(Task),
}

pub fn state_of(metadata: &Metadata) -> FileState {
    FileState {
        size: metadata.len() as i64,
        modified: modified_ms(metadata) as i64,
    }
}

impl Analysis {
    fn lock(&self) -> MutexGuard<'_, Option<Store>> {
        self.store
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn enable(&self, enabled: bool) {
        if enabled {
            self.failures.store(0, Ordering::Relaxed);
            self.unwritable.store(false, Ordering::Relaxed);
        }
        self.enabled.store(enabled, Ordering::SeqCst);
    }

    /// Lire le texte, ou non : les photos vues autrement seront à compléter.
    pub fn want_text(&self, wanted: bool) {
        self.without_text.store(!wanted, Ordering::SeqCst);
        if let Some(store) = self.lock().as_mut() {
            store.want_text(wanted);
        }
    }

    pub fn reads_text(&self) -> bool {
        !self.without_text.load(Ordering::SeqCst)
    }

    /// Pourquoi l'analyse n'avance pas, en dehors de la batterie.
    pub fn stopped(&self) -> Option<&'static str> {
        if !self.enabled.load(Ordering::SeqCst) {
            Some("arrêtée")
        } else if self.unwritable.load(Ordering::Relaxed) {
            Some("enregistrement impossible")
        } else if self.failures.load(Ordering::Relaxed) >= MAX_FAILURES {
            Some("indisponible")
        } else {
            None
        }
    }

    /// Ouvre la base au premier besoin.
    fn open(&self, file: &Path) -> Result<(), String> {
        let mut slot = self.lock();
        if slot.is_none() {
            if let Some(dir) = file.parent() {
                fs::create_dir_all(dir).map_err(|error| error.to_string())?;
            }
            let mut store =
                Store::open(file, vision::engine_version()).map_err(|error| error.to_string())?;
            store.want_text(self.reads_text());
            *slot = Some(store);
        }
        Ok(())
    }

    /// Lit les résultats ; rien si aucune photo n'a jamais été analysée.
    fn read<T>(
        &self,
        file: &Path,
        read: impl FnOnce(&mut Store) -> rusqlite::Result<T>,
    ) -> Result<Option<T>, String> {
        if file.exists() {
            self.open(file)?;
        }
        self.lock()
            .as_mut()
            .map(read)
            .transpose()
            .map_err(|error| error.to_string())
    }

    /// Photos déjà analysées ; vide si la base ne s'ouvre pas (l'analyse est alors arrêtée).
    pub fn known(&self, file: &Path) -> HashMap<String, FileState> {
        let known = self.open(file).and_then(|()| {
            self.lock().as_ref().map_or(Ok(HashMap::new()), |store| {
                store.known().map_err(|error| error.to_string())
            })
        });
        known.unwrap_or_else(|_| {
            self.unwritable.store(true, Ordering::Relaxed);
            HashMap::new()
        })
    }

    /// Une erreur de la base arrête l'analyse jusqu'à la liste suivante : inutile d'insister.
    fn written(&self, result: rusqlite::Result<bool>) -> Outcome {
        match result {
            Ok(true) => Outcome::Done,
            // Texte à relire au prochain passage.
            Ok(false) => Outcome::Later,
            Err(_) => {
                self.unwritable.store(true, Ordering::Relaxed);
                Outcome::Later
            }
        }
    }

    /// Cette photo reste-t-elle à analyser ? `listed` : son chemin dans la bibliothèque.
    pub fn claim(&self, listed: &str, path: &Path, metadata: &Metadata) -> Claim {
        let state = state_of(metadata);
        let later = Claim::Settled(Outcome::Later);
        if self.stopped().is_some() {
            return later;
        }
        let same_size = {
            let slot = self.lock();
            let Some(store) = slot.as_ref() else {
                return later;
            };
            if store.is_fresh(listed, state).unwrap_or(false) {
                return Claim::Settled(Outcome::Done);
            }
            store.has_size(state.size).unwrap_or(false)
        };
        // Lecture du fichier hors du verrou : un disque réseau peut être lent.
        let Ok(mark) = mark_of(path) else {
            return later;
        };
        let mut slot = self.lock();
        let Some(store) = slot.as_mut() else {
            return later;
        };
        if same_size && store.adopt(listed, state, &mark).unwrap_or(false) {
            return Claim::Settled(Outcome::Done);
        }
        Claim::Todo(Task {
            path: listed.to_owned(),
            state,
            mark,
            epoch: self.epoch.load(Ordering::SeqCst),
        })
    }

    /// À appeler juste avant d'analyser, et pas plus tôt : si MetaMap tombe, seules les photos en
    /// cours d'analyse sont soupçonnées. `Some` : finalement rien à faire.
    pub fn start(&self, task: &Task) -> Option<Outcome> {
        let mut slot = self.lock();
        let Some(store) = slot.as_mut() else {
            return Some(Outcome::Later);
        };
        match store.begin(&task.path) {
            Ok(true) => None,
            Ok(false) => Some(self.written(store.save(&task.path, task.state, &task.mark, None))),
            Err(error) => Some(self.written(Err(error))),
        }
    }

    /// Range le résultat, sauf si l'analyse a été arrêtée ou effacée entre-temps.
    fn save(&self, task: &Task, found: Option<&Findings>) -> Outcome {
        let mut slot = self.lock();
        let Some(store) = slot.as_mut() else {
            return Outcome::Later;
        };
        if !self.enabled.load(Ordering::SeqCst) || task.epoch != self.epoch.load(Ordering::SeqCst) {
            let _ = store.cancel(&task.path);
            return Outcome::Later;
        }
        self.written(store.save(&task.path, task.state, &task.mark, found))
    }

    fn give_up(&self, task: &Task) -> Outcome {
        if let Some(store) = self.lock().as_ref() {
            let _ = store.cancel(&task.path);
        }
        Outcome::Later
    }

    /// Suite de `claim`. `found` : `None` si macOS n'a pas su ouvrir le fichier.
    pub fn finish(
        &self,
        task: &Task,
        path: &Path,
        found: Option<Result<Findings, String>>,
    ) -> Outcome {
        match found {
            Some(Ok(found)) => {
                self.failures.store(0, Ordering::Relaxed);
                self.save(task, Some(&found))
            }
            Some(Err(_)) => {
                self.failures.fetch_add(1, Ordering::Relaxed);
                self.give_up(task)
            }
            // Illisible pour de bon, ou disque débranché au mauvais moment ?
            None => match fs::metadata(path) {
                Ok(metadata)
                    if state_of(&metadata) == task.state
                        && mark_of(path).is_ok_and(|mark| mark == task.mark) =>
                {
                    self.save(task, None)
                }
                _ => self.give_up(task),
            },
        }
    }

    /// Fin d'un passage complet : les photos effacées du disque sont oubliées.
    pub fn forget_missing(&self, listed: &HashSet<String>, roots: &[PathBuf]) {
        if self.stopped().is_none()
            && let Some(store) = self.lock().as_mut()
        {
            let _ = store.forget_missing(listed, roots);
        }
    }
}

pub fn store_file<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("analyse.sqlite"))
}

/// Fermeture normale de l'application.
pub fn close<R: Runtime>(app: &AppHandle<R>) {
    if let Some(store) = app.state::<Analysis>().lock().as_ref() {
        let _ = store.close_attempts();
    }
}

#[derive(Serialize)]
pub struct AnalysisInfo {
    /// Fichiers analysés, y compris ceux des disques débranchés.
    count: i64,
    /// Parmi eux, ceux que macOS ne sait pas ouvrir.
    unreadable: i64,
    bytes: u64,
}

/// Place occupée par l'analyse (Réglages).
#[tauri::command]
pub async fn analysis_info(
    app: AppHandle,
    analysis: State<'_, Analysis>,
) -> Result<AnalysisInfo, String> {
    let file = store_file(&app).ok_or("dossier de l’application introuvable")?;
    if file.exists() {
        analysis.open(&file)?;
    }
    let slot = analysis.lock();
    let Some(store) = slot.as_ref() else {
        return Ok(AnalysisInfo {
            count: 0,
            unreadable: 0,
            bytes: 0,
        });
    };
    let (count, unreadable) = store.counts().map_err(|error| error.to_string())?;
    Ok(AnalysisInfo {
        count,
        unreadable,
        bytes: store.bytes(),
    })
}

/// Cherche dans les résultats, même quand l'analyse est en pause : pour chaque demande, les photos
/// qui répondent, de la plus belle à la moins belle.
#[tauri::command]
pub async fn search_analysis(
    app: AppHandle,
    queries: Vec<Query>,
) -> Result<Vec<Vec<String>>, String> {
    let file = store_file(&app).ok_or("dossier de l’application introuvable")?;
    // La première recherche lit toute la base : hors des fils qui servent l'interface.
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Analysis>()
            .read(&file, |store| store.find(&queries))
            .map(|found| found.unwrap_or_else(|| vec![Vec::new(); queries.len()]))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Ce que l'analyse sait d'une photo ; rien si elle n'est pas encore analysée.
#[tauri::command]
pub async fn photo_analysis(
    app: AppHandle,
    analysis: State<'_, Analysis>,
    path: String,
) -> Result<Option<Details>, String> {
    let file = store_file(&app).ok_or("dossier de l’application introuvable")?;
    Ok(analysis
        .read(&file, |store| store.details(&path))?
        .flatten())
}

/// Fichiers à trier dans l'onglet Ménage : illisibles, peut-être flous, documents.
#[tauri::command]
pub async fn files_to_sort(app: AppHandle) -> Result<ToSort, String> {
    with_store(app, |store| store.to_sort()).await
}

/// Redonne leur chance aux fichiers illisibles ; rend leur nombre. L'interface renvoie ensuite la liste.
#[tauri::command]
pub async fn retry_unreadable(app: AppHandle) -> Result<usize, String> {
    with_store(app, Store::retry_unreadable).await
}

/// Efface les résultats des dossiers que l'utilisateur ne veut plus voir analysés.
#[tauri::command]
pub async fn forget_analysed(app: AppHandle, folders: Vec<PathBuf>) -> Result<usize, String> {
    app.state::<Analysis>().epoch.fetch_add(1, Ordering::SeqCst);
    with_store(app, move |store| store.forget_under(&folders)).await
}

/// Travail sur la base, hors des fils qui servent l'interface ; valeur vide s'il n'y a pas de base.
async fn with_store<T: Default + Send + 'static>(
    app: AppHandle,
    work: impl FnOnce(&mut Store) -> rusqlite::Result<T> + Send + 'static,
) -> Result<T, String> {
    let file = store_file(&app).ok_or("dossier de l’application introuvable")?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Analysis>()
            .read(&file, work)
            .map(Option::unwrap_or_default)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Efface toute l'analyse et l'arrête : elle ne reprendra que si on la relance.
#[tauri::command]
pub async fn clear_analysis(app: AppHandle, analysis: State<'_, Analysis>) -> Result<(), String> {
    let file = store_file(&app).ok_or("dossier de l’application introuvable")?;
    analysis.enable(false);
    if file.exists() {
        analysis.open(&file)?;
    }
    if let Some(store) = analysis.lock().take() {
        store.erase().map_err(|error| error.to_string())?;
    }
    crate::thumbnails::analysis_changed(&app);
    Ok(())
}

/// Met l'analyse en pause tout de suite. Elle reprend avec la liste suivante (prepare_thumbnails).
#[tauri::command]
pub async fn pause_analysis(app: AppHandle, analysis: State<'_, Analysis>) -> Result<(), String> {
    analysis.enable(false);
    crate::thumbnails::analysis_changed(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bench(name: &str) -> (PathBuf, Analysis) {
        let dir = std::env::temp_dir().join(format!("metamap-suivi-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let analysis = Analysis::default();
        analysis.enable(true);
        analysis.known(&dir.join("analyse.sqlite"));
        (dir, analysis)
    }

    fn claim(analysis: &Analysis, path: &Path) -> Claim {
        analysis.claim(&path.to_string_lossy(), path, &fs::metadata(path).unwrap())
    }

    fn task(analysis: &Analysis, path: &Path) -> Task {
        match claim(analysis, path) {
            Claim::Todo(task) => task,
            Claim::Settled(outcome) => panic!("rien à analyser : {outcome:?}"),
        }
    }

    fn settled(claim: Claim) -> Outcome {
        match claim {
            Claim::Settled(outcome) => outcome,
            Claim::Todo(task) => panic!("encore à analyser : {task:?}"),
        }
    }

    #[test]
    fn une_photo_n_est_analysee_qu_une_fois_meme_renommee() {
        let (dir, analysis) = bench("une-fois");
        let photo = dir.join("a.jpg");
        fs::write(&photo, b"photo").unwrap();
        let first = task(&analysis, &photo);
        assert_eq!(
            analysis.finish(&first, &photo, Some(Ok(Findings::default()))),
            Outcome::Later,
            "texte pas lu : à revoir"
        );
        let first = task(&analysis, &photo);
        let found = Findings {
            text: Some(String::new()),
            ..Findings::default()
        };
        assert_eq!(
            analysis.finish(&first, &photo, Some(Ok(found))),
            Outcome::Done
        );
        assert_eq!(settled(claim(&analysis, &photo)), Outcome::Done);
        let renamed = dir.join("b.jpg");
        fs::rename(&photo, &renamed).unwrap();
        assert_eq!(settled(claim(&analysis, &renamed)), Outcome::Done);
        fs::write(&renamed, b"retouche").unwrap();
        task(&analysis, &renamed);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn un_fichier_illisible_est_retenu_mais_pas_un_disque_debranche() {
        let (dir, analysis) = bench("illisible");
        let photo = dir.join("a.jpg");
        fs::write(&photo, b"pas une image").unwrap();
        let first = task(&analysis, &photo);
        assert_eq!(analysis.finish(&first, &photo, None), Outcome::Done);
        assert_eq!(settled(claim(&analysis, &photo)), Outcome::Done);
        let other = dir.join("b.jpg");
        fs::write(&other, b"autre").unwrap();
        let second = task(&analysis, &other);
        fs::remove_file(&other).unwrap();
        assert_eq!(analysis.finish(&second, &other, None), Outcome::Later);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn rien_n_est_range_apres_une_pause_et_vision_en_panne_arrete_tout() {
        let (dir, analysis) = bench("pause");
        let photo = dir.join("a.jpg");
        fs::write(&photo, b"photo").unwrap();
        let first = task(&analysis, &photo);
        analysis.enable(false);
        assert_eq!(
            analysis.finish(&first, &photo, Some(Ok(Findings::default()))),
            Outcome::Later
        );
        assert_eq!(analysis.stopped(), Some("arrêtée"));
        analysis.enable(true);
        // Dossier effacé pendant l'analyse d'une de ses photos : le résultat ne revient pas après.
        let second = task(&analysis, &photo);
        analysis.epoch.fetch_add(1, Ordering::SeqCst);
        assert_eq!(
            analysis.finish(&second, &photo, Some(Ok(Findings::default()))),
            Outcome::Later
        );
        // Des échecs de Vision ne condamnent pas la photo.
        for _ in 0..MAX_FAILURES {
            let again = task(&analysis, &photo);
            assert_eq!(
                analysis.finish(&again, &photo, Some(Err("panne".into()))),
                Outcome::Later
            );
        }
        assert_eq!(analysis.stopped(), Some("indisponible"));
        analysis.enable(true);
        task(&analysis, &photo);
        let _ = fs::remove_dir_all(dir);
    }
}
