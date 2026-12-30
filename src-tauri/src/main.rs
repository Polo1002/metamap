// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Relancée par elle-même, sans fenêtre, pour préparer la lecture du texte (vision.rs).
    if std::env::args().nth(1).as_deref() == Some(metamap_lib::PREPARE_TEXT_READER) {
        std::process::exit(i32::from(!metamap_lib::prepare_text_reader()));
    }
    metamap_lib::run();
}
