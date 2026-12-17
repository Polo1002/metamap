//! Application Mac de MetaMap : la même interface que la version web, avec en plus l'accès direct
//! aux dossiers du Mac (mémorisés d'une session à l'autre), la Corbeille, l'enregistrement des
//! retouches à côté de l'original et des vignettes fabriquées par macOS.

mod bench;
mod files;
mod menu;
mod thumbnails;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(files::AllowedRoots::default())
        .register_asynchronous_uri_scheme_protocol("thumb", thumbnails::handle)
        .menu(menu::build)
        .on_menu_event(menu::handle)
        .setup(|app| {
            let handle = app.handle().clone();
            std::thread::spawn(move || thumbnails::prune_cache(&handle));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bench::bench_output,
            bench::bench_write,
            files::scan_folder,
            files::read_file_range,
            files::move_to_trash,
            files::save_next_to,
            files::copy_files,
            files::launch_paths,
            thumbnails::thumbnail_cache_size,
            thumbnails::clear_thumbnail_cache,
        ])
        .run(tauri::generate_context!())
        .expect("MetaMap n’a pas pu démarrer");
}
