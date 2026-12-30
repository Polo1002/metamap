//! Application Mac de MetaMap : la même interface que la version web, avec en plus l'accès direct
//! aux dossiers du Mac (mémorisés d'une session à l'autre), la Corbeille, l'enregistrement des
//! retouches à côté de l'original, des vignettes et une analyse des photos faites par macOS, et les
//! données de la bibliothèque dans un fichier, avec des sauvegardes. Les dossiers suivis sont relus dès qu'ils changent.

mod analysis;
mod analysis_search;
mod analysis_store;
mod bench;
mod copy;
mod duplicates;
mod files;
mod library;
mod media_info;
mod menu;
mod organize;
mod thumbnails;
mod vision;
mod watch;

pub use vision::{PREPARE_TEXT_READER, prepare_text_reader};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(files::AllowedRoots::default())
        .manage(library::Library::default())
        .manage(watch::Watcher::default())
        .manage(thumbnails::Preparation::default())
        .manage(analysis::Analysis::default())
        .register_asynchronous_uri_scheme_protocol("thumb", thumbnails::handle)
        .menu(menu::build)
        .on_menu_event(menu::handle)
        .setup(|app| {
            library::start(app.handle());
            let handle = app.handle().clone();
            std::thread::spawn(move || thumbnails::prune_cache(&handle));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bench::bench_output,
            bench::bench_write,
            files::scan_folder,
            files::folder_present,
            files::folder_covers,
            files::read_file_range,
            files::move_to_trash,
            files::save_next_to,
            copy::copy_files,
            copy::cancel_copy,
            duplicates::describe_copies,
            duplicates::unite_copies,
            duplicates::stop_duplicates,
            files::launch_paths,
            files::save_text_file,
            files::identify_files,
            files::folder_gone,
            files::folder_names,
            media_info::read_media_info,
            organize::list_folder_names,
            organize::organize_files,
            organize::undo_organize,
            organize::cancel_organize,
            organize::organize_history,
            organize::pending_moves,
            organize::settle_organize,
            watch::watch_folders,
            library::library_load,
            library::library_set,
            library::library_set_many,
            library::library_info,
            library::library_restore,
            library::library_export,
            library::library_import,
            thumbnails::thumbnail_cache_size,
            thumbnails::clear_thumbnail_cache,
            thumbnails::prepare_thumbnails,
            thumbnails::analyse_now,
            analysis::analysis_info,
            analysis::pause_analysis,
            analysis::clear_analysis,
            analysis::search_analysis,
            analysis::photo_analysis,
            analysis::files_to_sort,
            analysis::retry_unreadable,
            analysis::forget_analysed,
        ])
        .build(tauri::generate_context!())
        .expect("MetaMap n’a pas pu démarrer")
        .run(|app, event| {
            // Fermeture : les derniers changements de la bibliothèque sont écrits avant de quitter.
            if let tauri::RunEvent::Exit = event {
                library::flush(app);
                analysis::close(app);
            }
        });
}
