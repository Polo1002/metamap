//! Journal de mesures, pour chronométrer MetaMap (voir scripts/bench).
//!
//! Inactif par défaut. Lancé avec la variable d'environnement `METAMAP_BENCH=<fichier>`,
//! l'interface déroule un parcours de mesure et écrit ses résultats dans ce fichier
//! (une ligne JSON par mesure).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;

fn output() -> Option<PathBuf> {
    std::env::var_os("METAMAP_BENCH")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// Fichier du journal, ou `None` en usage normal.
#[tauri::command]
pub fn bench_output() -> Option<String> {
    output().map(|path| path.to_string_lossy().into_owned())
}

/// Ajoute des lignes au journal ; refusé si le journal n'a pas été demandé au lancement.
#[tauri::command]
pub fn bench_write(lines: Vec<String>) -> Result<(), String> {
    let path = output().ok_or("Journal de mesures inactif")?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|error| error.to_string())?;
    for line in lines {
        writeln!(file, "{}", line.replace('\n', " ")).map_err(|error| error.to_string())?;
    }
    Ok(())
}
