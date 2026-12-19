//! Barre de menus en français. Les commandes propres à MetaMap sont transmises à l'interface par
//! l'évènement « menu » (voir `onMenuCommand` dans src/platform/desktop.ts).

use tauri::menu::{
    AboutMetadataBuilder, Menu, MenuBuilder, MenuEvent, MenuItemBuilder, PredefinedMenuItem,
    SubmenuBuilder,
};
use tauri::{AppHandle, Emitter, Runtime};
use tauri_plugin_opener::OpenerExt;

const ADD_FOLDER: &str = "add-folder";
const REFRESH_FOLDERS: &str = "refresh-folders";
const TILES_LARGER: &str = "tiles-larger";
const TILES_SMALLER: &str = "tiles-smaller";
const UNDO: &str = "undo";
const SHOW_PALETTE: &str = "show-palette";
const SHOW_SHORTCUTS: &str = "show-shortcuts";

/// Entrées du menu Aide qui ouvrent une page dans le navigateur : identifiant, libellé, adresse.
/// Mêmes adresses que src/lib/helpLinks.ts et capabilities/default.json.
const HELP_LINKS: [(&str, &str, &str); 3] = [
    (
        "help-question",
        "Poser une question…",
        "https://github.com/Polo1002/metamap/discussions/categories/questions-et-aide",
    ),
    (
        "help-problem",
        "Signaler un problème…",
        "https://github.com/Polo1002/metamap/issues/new?template=probleme.yml",
    ),
    (
        "help-discord",
        "Serveur Discord MetaMap…",
        "https://discord.gg/DbfNd65EPA",
    ),
];

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let about = AboutMetadataBuilder::new()
        .version(Some(app.package_info().version.to_string()))
        .copyright(Some("© 2026 Polo1002"))
        .comments(Some("Galerie photo et vidéo locale, avec carte des lieux."))
        .build();

    let application = SubmenuBuilder::new(app, "MetaMap")
        .item(&PredefinedMenuItem::about(
            app,
            Some("À propos de MetaMap"),
            Some(about),
        )?)
        .separator()
        .item(&PredefinedMenuItem::services(app, Some("Services"))?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, Some("Masquer MetaMap"))?)
        .item(&PredefinedMenuItem::hide_others(
            app,
            Some("Masquer les autres"),
        )?)
        .item(&PredefinedMenuItem::show_all(app, Some("Tout afficher"))?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, Some("Quitter MetaMap"))?)
        .build()?;

    let file = SubmenuBuilder::new(app, "Fichier")
        .item(
            &MenuItemBuilder::with_id(ADD_FOLDER, "Ajouter un dossier…")
                .accelerator("CmdOrCtrl+O")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id(REFRESH_FOLDERS, "Actualiser les dossiers")
                .accelerator("CmdOrCtrl+R")
                .build(app)?,
        )
        .separator()
        .item(&PredefinedMenuItem::close_window(
            app,
            Some("Fermer la fenêtre"),
        )?)
        .build()?;

    // Indispensable pour copier, coller et tout sélectionner dans les champs de texte. « Annuler »
    // défait la dernière action de MetaMap (corbeille, favoris, albums), ou la saisie dans un champ.
    let edit = SubmenuBuilder::new(app, "Édition")
        .item(
            &MenuItemBuilder::with_id(UNDO, "Annuler")
                .accelerator("CmdOrCtrl+Z")
                .build(app)?,
        )
        .item(&PredefinedMenuItem::redo(app, Some("Rétablir"))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some("Couper"))?)
        .item(&PredefinedMenuItem::copy(app, Some("Copier"))?)
        .item(&PredefinedMenuItem::paste(app, Some("Coller"))?)
        .item(&PredefinedMenuItem::select_all(
            app,
            Some("Tout sélectionner"),
        )?)
        .build()?;

    let view = SubmenuBuilder::new(app, "Présentation")
        .item(
            &MenuItemBuilder::with_id(TILES_LARGER, "Agrandir les vignettes")
                .accelerator("CmdOrCtrl+=")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id(TILES_SMALLER, "Réduire les vignettes")
                .accelerator("CmdOrCtrl+-")
                .build(app)?,
        )
        .separator()
        .item(&PredefinedMenuItem::fullscreen(
            app,
            Some("Passer en plein écran"),
        )?)
        .build()?;

    let window = SubmenuBuilder::new(app, "Fenêtre")
        .item(&PredefinedMenuItem::minimize(
            app,
            Some("Placer dans le Dock"),
        )?)
        .item(&PredefinedMenuItem::maximize(
            app,
            Some("Réduire/agrandir"),
        )?)
        .build()?;

    let help = SubmenuBuilder::new(app, "Aide")
        .item(
            &MenuItemBuilder::with_id(SHOW_PALETTE, "Palette de commandes")
                .accelerator("CmdOrCtrl+K")
                .build(app)?,
        )
        .item(&MenuItemBuilder::with_id(SHOW_SHORTCUTS, "Raccourcis clavier").build(app)?)
        .separator();
    let help = HELP_LINKS
        .iter()
        .try_fold(help, |menu, (id, label, _)| {
            Ok::<_, tauri::Error>(menu.item(&MenuItemBuilder::with_id(*id, *label).build(app)?))
        })?
        .build()?;

    MenuBuilder::new(app)
        .items(&[&application, &file, &edit, &view, &window, &help])
        .build()
}

pub fn handle<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    let id = event.id().as_ref();
    if let Some((_, _, url)) = HELP_LINKS.iter().find(|(link, _, _)| *link == id) {
        if let Err(error) = app.opener().open_url(*url, None::<&str>) {
            eprintln!("MetaMap : ouverture de {url} impossible : {error}");
        }
        return;
    }
    let commands = [
        ADD_FOLDER,
        REFRESH_FOLDERS,
        TILES_LARGER,
        TILES_SMALLER,
        UNDO,
        SHOW_PALETTE,
        SHOW_SHORTCUTS,
    ];
    if commands.contains(&id) {
        let _ = app.emit("menu", id);
    }
}
