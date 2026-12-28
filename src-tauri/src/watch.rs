//! Suivi des dossiers en direct : macOS (FSEvents) signale les fichiers ajoutés, modifiés, renommés
//! ou supprimés dans les dossiers suivis. L'interface reçoit l'évènement « folders-changed » avec
//! les dossiers concernés et ne relit que ceux-là (seuls les fichiers nouveaux ou modifiés sont lus).

use crate::files::{AllowedRoots, is_skipped};
use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, State};

/// Évènement envoyé à l'interface, avec la liste des dossiers suivis où quelque chose a changé.
pub const EVENT: &str = "folders-changed";

#[derive(Default)]
pub struct Watcher(Mutex<Option<platform::Stream>>);

/// Un changement qui mérite une relecture : un dossier, ou un fichier dont l'extension est suivie.
/// Les éléments cachés (`.DS_Store`, dossiers commençant par un point) sont ignorés.
fn relevant(path: &Path, is_dir: bool, extensions: &HashSet<String>) -> bool {
    let hidden = path.components().any(|component| {
        component
            .as_os_str()
            .to_str()
            .is_some_and(|name| name.starts_with('.') && name.len() > 1)
    });
    if hidden {
        return false;
    }
    is_dir
        || path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extensions.contains(&extension.to_lowercase()))
}

/// Dossier suivi qui contient ce chemin : le plus proche, quand un dossier suivi à part se trouve
/// dans un autre (Google Drive, dans la « Bibliothèque » du dossier personnel).
fn owner_of<'a>(roots: &'a [String], path: &Path) -> Option<&'a str> {
    roots
        .iter()
        .map(String::as_str)
        .filter(|root| path.starts_with(root))
        .max_by_key(|root| root.len())
}

/// Changement dans un dossier que la lecture saute (« Bibliothèque », vignettes de MetaMap…) : relire
/// ne donnerait rien, et les applications y écrivent sans arrêt.
fn skipped(roots: &[String], path: &Path, is_dir: bool) -> bool {
    let folder = if is_dir { Some(path) } else { path.parent() };
    owner_of(roots, path)
        .zip(folder)
        .is_some_and(|(root, folder)| is_skipped(Path::new(root), folder))
}

/// Dossiers suivis touchés par les chemins signalés. Un chemin hors de tous les dossiers (macOS
/// peut l'écrire autrement) fait relire tous les dossiers, par prudence.
fn touched_roots<'a>(roots: &'a [String], paths: &[String]) -> Vec<&'a str> {
    let mut touched = Vec::new();
    for path in paths {
        match owner_of(roots, Path::new(path)) {
            Some(root) => touched.push(root),
            None => return roots.iter().map(String::as_str).collect(),
        }
    }
    touched.sort_unstable();
    touched.dedup();
    touched
}

/// Remplace la liste des dossiers suivis. Seuls les dossiers déjà ouverts dans l'application sont
/// acceptés ; une liste vide arrête le suivi.
#[tauri::command]
pub fn watch_folders(
    app: AppHandle,
    roots: State<AllowedRoots>,
    watcher: State<Watcher>,
    paths: Vec<String>,
    extensions: Vec<String>,
) {
    let mut paths: Vec<String> = paths
        .iter()
        .filter_map(|path| roots.check(path).ok())
        .map(|path| path.to_string_lossy().into_owned())
        .collect();
    paths.sort();
    paths.dedup();
    let extensions = extensions
        .into_iter()
        .map(|extension| extension.to_lowercase())
        .collect();

    let mut current = watcher
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    // L'ancien suivi s'arrête avant que le nouveau commence.
    *current = None;
    if !paths.is_empty() {
        *current = platform::Stream::start(app, paths, extensions);
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{EVENT, relevant, skipped, touched_roots};
    use dispatch2::{DispatchQueue, DispatchRetained};
    use objc2_core_foundation::{CFArray, CFRetained, CFString};
    use std::collections::HashSet;
    use std::ffi::{CStr, c_char, c_void};
    use std::path::Path;
    use tauri::{AppHandle, Emitter};

    type StreamRef = *mut c_void;
    type Callback =
        unsafe extern "C" fn(StreamRef, *mut c_void, usize, *mut c_void, *const u32, *const u64);

    /// Équivalent de `FSEventStreamContext`.
    #[repr(C)]
    struct Context {
        version: isize,
        info: *mut c_void,
        retain: Option<unsafe extern "C" fn(*const c_void) -> *const c_void>,
        release: Option<unsafe extern "C" fn(*const c_void)>,
        copy_description: Option<unsafe extern "C" fn(*const c_void) -> *const c_void>,
    }

    const SINCE_NOW: u64 = u64::MAX;
    /// Un évènement par fichier (et non par dossier).
    const CREATE_FILE_EVENTS: u32 = 0x10;
    /// Évènements regroupés sur cette durée : une copie de 500 photos ne déclenche que quelques relectures.
    const LATENCY_SECONDS: f64 = 1.5;
    const EVENT_MUST_SCAN_SUBDIRS: u32 = 0x1;
    const EVENT_ITEM_IS_DIR: u32 = 0x0002_0000;

    #[link(name = "CoreServices", kind = "framework")]
    unsafe extern "C" {
        fn FSEventStreamCreate(
            allocator: *const c_void,
            callback: Callback,
            context: *mut Context,
            paths_to_watch: *const c_void,
            since_when: u64,
            latency: f64,
            flags: u32,
        ) -> StreamRef;
        fn FSEventStreamSetDispatchQueue(stream: StreamRef, queue: *mut c_void);
        fn FSEventStreamStart(stream: StreamRef) -> u8;
        fn FSEventStreamStop(stream: StreamRef);
        fn FSEventStreamInvalidate(stream: StreamRef);
        fn FSEventStreamRelease(stream: StreamRef);
    }

    /// Données confiées au flux : libérées par macOS (fonction `release_info`) quand le flux disparaît.
    struct Info {
        app: AppHandle,
        roots: Vec<String>,
        extensions: HashSet<String>,
    }

    pub struct Stream {
        stream: StreamRef,
        _queue: DispatchRetained<DispatchQueue>,
    }

    // Le flux n'est créé, arrêté et libéré que sous le verrou de `Watcher`.
    unsafe impl Send for Stream {}

    impl Stream {
        pub fn start(
            app: AppHandle,
            roots: Vec<String>,
            extensions: HashSet<String>,
        ) -> Option<Self> {
            let strings: Vec<CFRetained<CFString>> =
                roots.iter().map(|root| CFString::from_str(root)).collect();
            let refs: Vec<&CFString> = strings.iter().map(|string| &**string).collect();
            let array = CFArray::from_objects(&refs);
            let info = Box::into_raw(Box::new(Info {
                app,
                roots,
                extensions,
            }))
            .cast::<c_void>();
            let mut context = Context {
                version: 0,
                info,
                retain: None,
                release: Some(release_info),
                copy_description: None,
            };
            // SAFETY : arguments conformes à la documentation d'Apple ; `context` est recopié par
            // FSEventStreamCreate, `info` reste valable jusqu'à l'appel de `release_info`.
            unsafe {
                let stream = FSEventStreamCreate(
                    std::ptr::null(),
                    callback,
                    &mut context,
                    CFRetained::as_ptr(&array).as_ptr().cast(),
                    SINCE_NOW,
                    LATENCY_SECONDS,
                    CREATE_FILE_EVENTS,
                );
                if stream.is_null() {
                    release_info(info);
                    return None;
                }
                let queue = DispatchQueue::new("com.polo1002.metamap.suivi-dossiers", None);
                FSEventStreamSetDispatchQueue(
                    stream,
                    DispatchRetained::as_ptr(&queue).as_ptr().cast(),
                );
                if FSEventStreamStart(stream) == 0 {
                    FSEventStreamInvalidate(stream);
                    FSEventStreamRelease(stream);
                    return None;
                }
                Some(Self {
                    stream,
                    _queue: queue,
                })
            }
        }
    }

    impl Drop for Stream {
        fn drop(&mut self) {
            // SAFETY : flux créé et démarré par `start`, libéré une seule fois.
            unsafe {
                FSEventStreamStop(self.stream);
                FSEventStreamInvalidate(self.stream);
                FSEventStreamRelease(self.stream);
            }
        }
    }

    unsafe extern "C" fn release_info(info: *const c_void) {
        // SAFETY : pointeur créé par Box::into_raw dans `start`, libéré une seule fois par macOS.
        drop(unsafe { Box::from_raw(info.cast_mut().cast::<Info>()) });
    }

    unsafe extern "C" fn callback(
        _stream: StreamRef,
        info: *mut c_void,
        count: usize,
        event_paths: *mut c_void,
        event_flags: *const u32,
        _event_ids: *const u64,
    ) {
        // SAFETY : FSEvents fournit `count` chemins (texte C) et autant d'indicateurs ; `info` est
        // celui donné à la création du flux.
        let (info, paths, flags) = unsafe {
            (
                &*info.cast::<Info>(),
                std::slice::from_raw_parts(event_paths.cast::<*const c_char>(), count),
                std::slice::from_raw_parts(event_flags, count),
            )
        };
        let mut changed = Vec::new();
        for (&path, &flag) in paths.iter().zip(flags) {
            // SAFETY : chemin terminé par un zéro, valable pendant l'appel.
            let Ok(path) = unsafe { CStr::from_ptr(path) }.to_str() else {
                continue;
            };
            let rescan = flag & EVENT_MUST_SCAN_SUBDIRS != 0;
            let is_dir = rescan || flag & EVENT_ITEM_IS_DIR != 0;
            if (rescan || relevant(Path::new(path), is_dir, &info.extensions))
                && !skipped(&info.roots, Path::new(path), is_dir)
            {
                changed.push(path.to_owned());
            }
        }
        if changed.is_empty() {
            return;
        }
        let roots = touched_roots(&info.roots, &changed);
        let _ = info.app.emit(EVENT, roots);
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use std::collections::HashSet;
    use tauri::AppHandle;

    pub struct Stream;

    impl Stream {
        pub fn start(
            _app: AppHandle,
            _roots: Vec<String>,
            _extensions: HashSet<String>,
        ) -> Option<Self> {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn extensions() -> HashSet<String> {
        ["jpg", "heic", "mov"]
            .iter()
            .map(|extension| extension.to_string())
            .collect()
    }

    #[test]
    fn keeps_media_and_folders_only() {
        let extensions = extensions();
        assert!(relevant(
            Path::new("/Photos/2024/IMG_1.JPG"),
            false,
            &extensions
        ));
        assert!(relevant(
            Path::new("/Photos/2024/clip.mov"),
            false,
            &extensions
        ));
        assert!(relevant(Path::new("/Photos/Vacances"), true, &extensions));
        assert!(!relevant(
            Path::new("/Photos/notes.txt"),
            false,
            &extensions
        ));
        assert!(!relevant(
            Path::new("/Photos/.DS_Store"),
            false,
            &extensions
        ));
        assert!(!relevant(
            Path::new("/Photos/.cache/IMG_1.jpg"),
            false,
            &extensions
        ));
        assert!(!relevant(
            Path::new("/Photos/IMG_1.jpg.metamap-partiel"),
            false,
            &extensions
        ));
    }

    #[test]
    fn finds_the_folders_touched() {
        let roots = vec![
            "/Users/a/Photos".to_string(),
            "/Volumes/Disque/Images".to_string(),
        ];
        let one = touched_roots(
            &roots,
            &[
                "/Users/a/Photos/2024/IMG_1.jpg".into(),
                "/Users/a/Photos".into(),
            ],
        );
        assert_eq!(one, vec!["/Users/a/Photos"]);
        // « Photos 2 » n'est pas dans « Photos ».
        let unknown = touched_roots(&roots, &["/Users/a/Photos 2/IMG_1.jpg".into()]);
        assert_eq!(unknown.len(), 2);
    }

    /// Sans cette règle, chaque vignette écrite par MetaMap faisait relire le dossier personnel.
    #[test]
    fn ignores_what_reading_skips() {
        let home = std::env::temp_dir().join(format!("metamap-suivi-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        for folder in ["Library/Application Support", "Library/Preferences"] {
            std::fs::create_dir_all(home.join(folder)).unwrap();
        }
        let drive = home.join("Library/CloudStorage/Drive");
        let roots = [&home, &drive].map(|root| root.to_string_lossy().into_owned());
        let ignored = |path: &str, is_dir| skipped(&roots, &home.join(path), is_dir);
        assert!(ignored(
            "Library/Caches/com.polo1002.metamap/thumbnails/0a/b.jpg",
            false
        ));
        assert!(ignored("Library/Caches", true));
        assert!(ignored("Library", true));
        assert!(!ignored("Images/IMG_1.jpg", false));
        assert!(!ignored("Images", true));
        // Google Drive, suivi à part : ses changements lui reviennent, pas au dossier personnel.
        assert!(!ignored("Library/CloudStorage/Drive/IMG_1.jpg", false));
        let changed = drive.join("IMG_1.jpg").to_string_lossy().into_owned();
        assert_eq!(touched_roots(&roots, &[changed]), [roots[1].as_str()]);
        std::fs::remove_dir_all(&home).unwrap();
    }
}
