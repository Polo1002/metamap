import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener';
import { MEDIA_EXTENSIONS } from '../lib/files';
import { mimeTypeOf, type MediaFile } from '../lib/mediaFile';
import { basename } from '../lib/paths';
import type { FileBackend } from '../lib/storage';

/**
 * Fonctions propres à l'application Mac (Tauri). Dans la version web, `isDesktopApp` vaut false et
 * rien d'autre de ce module n'est appelé.
 */
export const isDesktopApp = isTauri();

export interface ScannedFile {
  rel: string;
  size: number;
  modified: number;
}

export interface ScanResult {
  /** Chemin absolu réel du dossier. */
  root: string;
  name: string;
  /** Numéro du volume, à redonner à `folderPresent`. */
  device: number;
  files: ScannedFile[];
  /** Sous-dossiers illisibles (chemins relatifs, vide pour le dossier lui-même) : contenu inconnu, pas supprimé. */
  unreadable: string[];
}

/** missing : dossier ou disque absent ; denied : refusé par macOS ; unreadable : erreur de lecture. */
export type ScanProblem = 'missing' | 'denied' | 'notFolder' | 'unreadable';

/** Pourquoi `scanFolder` a échoué. */
export function scanProblemOf(error: unknown): ScanProblem {
  const kind = (error as { kind?: unknown } | null)?.kind;
  return kind === 'missing' || kind === 'denied' || kind === 'notFolder' ? kind : 'unreadable';
}

export interface WrittenFile {
  path: string;
  size: number;
  modified: number;
}

/** Fichier du disque, lu à la demande (rien n'est chargé en mémoire tant qu'on ne le lit pas). */
export function nativeFile(path: string, size: number, modified: number): MediaFile {
  const name = basename(path);
  const type = mimeTypeOf(name);
  const url = convertFileSrc(path);
  return {
    name,
    size,
    lastModified: modified,
    type,
    path,
    browserFile: null,
    directUrl: url,
    exifInput: url,
    read: async (start, end) => new Uint8Array(await invoke<ArrayBuffer>('read_file_range', { path, start, end })),
    blob: async () => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Lecture impossible (${response.status}) : ${path}`);
      const blob = await response.blob();
      return blob.type || !type ? blob : new Blob([blob], { type });
    },
  };
}

export async function pickFolders(): Promise<string[]> {
  const result = await open({ directory: true, multiple: true, title: 'Ajouter des dossiers à MetaMap' });
  if (!result) return [];
  return Array.isArray(result) ? result : [result];
}

export function scanFolder(path: string): Promise<ScanResult> {
  return invoke<ScanResult>('scan_folder', { path, extensions: MEDIA_EXTENSIONS });
}

/** Le dossier est-il toujours là, sur le même volume (`device` donné par `scanFolder`) ? */
export function folderPresent(path: string, device: number): Promise<boolean> {
  return invoke<boolean>('folder_present', { path, device });
}

/**
 * Lire `root` lit-il aussi le dossier `path` ? Non s'il est dans une partie que MetaMap saute, comme
 * le dossier « Bibliothèque » de macOS, où se trouvent iCloud Drive et Google Drive.
 */
export function folderCovers(root: string, path: string): Promise<boolean> {
  return invoke<boolean>('folder_covers', { root, path });
}

/** missing : fichier ou disque absent ; changed : ce n'est plus le fichier lu ; refused : refusé par macOS. */
export type TrashProblem = 'missing' | 'changed' | 'refused';

export interface TrashOutcome {
  path: string;
  problem: TrashProblem | null;
  message: string | null;
}

/**
 * Met les fichiers dans la Corbeille du Mac. Chacun n'y va que s'il est toujours celui que MetaMap a
 * lu (même taille, même date) ; sinon il reste en place et `problem` dit pourquoi.
 */
export function moveToMacTrash(files: Array<{ path: string; size: number; modified: number }>): Promise<TrashOutcome[]> {
  return invoke('move_to_trash', { files });
}

/** Enregistre une copie dans le dossier du fichier d'origine, sans jamais écraser un fichier. */
export async function saveNextTo(originalPath: string, name: string, blob: Blob): Promise<WrittenFile> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return invoke<WrittenFile>('save_next_to', bytes, {
    headers: { 'x-original': encodeURIComponent(originalPath), 'x-name': encodeURIComponent(name) },
  });
}

/** Demande un dossier puis y copie les fichiers. Renvoie null si l'utilisateur annule. */
export async function copyFilesToFolder(paths: string[]): Promise<{ copied: number; failed: string[]; destination: string } | null> {
  const destination = await open({ directory: true, multiple: false, title: 'Copier dans le dossier…' });
  if (!destination || Array.isArray(destination)) return null;
  const result = await invoke<{ copied: number; failed: string[] }>('copy_files', { paths, destination });
  return { ...result, destination };
}

export function revealInFinder(path: string): Promise<void> {
  return revealItemInDir(path);
}

/** Ouvre une adresse web dans le navigateur par défaut du Mac (adresses permises : capabilities/default.json). */
export function openInBrowser(url: string): Promise<void> {
  return openUrl(url);
}

/** Adresse de la vignette fabriquée par macOS ; la date de modification évite de resservir une ancienne vignette. */
export function nativeThumbnailUrl(path: string, size: number, version: number): string {
  return `${convertFileSrc(path, 'thumb')}?size=${Math.round(size)}&v=${Math.round(version)}`;
}

/** Préparation des vignettes à l'avance : où elle en est, et pourquoi elle attend. */
export interface PreparationStatus {
  done: number;
  total: number;
  /** « batterie », « économie d'énergie » ou « cache plein » ; null quand elle avance. */
  paused: string | null;
}

/** Remplace la liste des vignettes à préparer : [chemin, taille demandée], dans l'ordre voulu. */
export function prepareThumbnails(items: Array<[string, number]>): Promise<PreparationStatus> {
  return invoke<PreparationStatus>('prepare_thumbnails', { items });
}

export function onThumbnailPreparation(handler: (status: PreparationStatus) => void): () => void {
  let unlisten: (() => void) | null = null;
  let stopped = false;
  void listen<PreparationStatus>('thumbnails-preparation', (event) => handler(event.payload)).then((stop) => {
    if (stopped) stop();
    else unlisten = stop;
  });
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/** Parcours de mesure (scripts/bench) : fichier du journal, ou null en usage normal. */
export function benchOutput(): Promise<string | null> {
  return invoke<string | null>('bench_output');
}

export function benchWrite(lines: string[]): Promise<void> {
  return invoke('bench_write', { lines });
}

export function launchPaths(): Promise<string[]> {
  return invoke<string[]>('launch_paths');
}

export function thumbnailCacheSize(): Promise<number> {
  return invoke<number>('thumbnail_cache_size');
}

export function clearThumbnailCache(): Promise<void> {
  return invoke('clear_thumbnail_cache');
}

/** Fichier de la bibliothèque (favoris, albums, corbeille, dossiers, réglages), géré par `library.rs`. */
export const libraryBackend: FileBackend = {
  load: () => invoke('library_load'),
  set: (key, json) => invoke('library_set', { key, json }),
  setMany: (values) => invoke('library_set_many', { values }),
  onError: (handler) => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void listen<string>('library-error', (event) => handler(event.payload)).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },
};

export interface LibraryBackup {
  name: string;
  /** Date de l'état sauvegardé, en millisecondes. */
  modified: number;
  size: number;
  kind: 'daily' | 'before-restore' | 'before-import';
}

export interface LibraryInfo {
  path: string;
  exists: boolean;
  backups: LibraryBackup[];
  lastError: string | null;
}

export function libraryInfo(): Promise<LibraryInfo> {
  return invoke<LibraryInfo>('library_info');
}

/** Remplace les données par une sauvegarde, après avoir copié l'état actuel. */
export function restoreLibraryBackup(name: string): Promise<void> {
  return invoke('library_restore', { name });
}

/** Demande où enregistrer, puis exporte. Renvoie le chemin, ou null si l'on annule. */
export function exportLibrary(): Promise<string | null> {
  return invoke<string | null>('library_export');
}

/** Demande un fichier de sauvegarde, puis remplace les données. Renvoie son nom, ou null si l'on annule. */
export function importLibrary(): Promise<string | null> {
  return invoke<string | null>('library_import');
}

export type DropEvent = { type: 'enter' } | { type: 'leave' } | { type: 'drop'; paths: string[] };

/** Glisser-déposer depuis le Finder : l'application reçoit les chemins complets. */
export function onFileDrop(handler: (event: DropEvent) => void): () => void {
  let unlisten: (() => void) | null = null;
  let disposed = false;
  void getCurrentWebview()
    .onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter') handler({ type: 'enter' });
      else if (payload.type === 'leave') handler({ type: 'leave' });
      else if (payload.type === 'drop') handler({ type: 'drop', paths: payload.paths });
    })
    .then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/** Suit en direct les dossiers donnés (remplace la liste précédente ; vide : arrête le suivi). */
export function watchFolders(paths: string[]): Promise<void> {
  return invoke('watch_folders', { paths, extensions: MEDIA_EXTENSIONS });
}

/** Dossiers suivis où des fichiers ont été ajoutés, modifiés, renommés ou supprimés (chemins réels). */
export function onFoldersChanged(handler: (paths: string[]) => void): () => void {
  let unlisten: (() => void) | null = null;
  let stopped = false;
  void listen<string[]>('folders-changed', (event) => handler(event.payload)).then((stop) => {
    if (stopped) stop();
    else unlisten = stop;
  });
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/** Empreintes SHA-256 du contenu des fichiers (null : fichier illisible). */
export function hashFiles(paths: string[]): Promise<Array<string | null>> {
  return invoke<Array<string | null>>('hash_files', { paths });
}

/** Informations lues par l'application (ImageIO pour les photos, structure MP4 / QuickTime pour les vidéos). */
export interface NativeMediaInfo {
  /** Dimensions affichées (orientation appliquée). */
  width: number;
  height: number;
  /** Photo : « 2024:07:14 10:00:00 » (heure locale) ; vidéo : « 2024-07-14T10:00:00+0200 » ou « … UTC ». */
  date?: string;
  make?: string;
  model?: string;
  lens?: string;
  description?: string;
  lat?: number;
  lon?: number;
  fNumber?: number;
  exposureTime?: number;
  focalLength?: number;
  iso?: number;
  duration?: number;
  fps?: number;
  codec?: string;
  metadataCount: number;
}

/** Plusieurs fichiers à la fois, dans l'ordre des chemins ; null : format à lire dans la page. */
export function readMediaInfo(paths: string[]): Promise<Array<NativeMediaInfo | null>> {
  return invoke<Array<NativeMediaInfo | null>>('read_media_info', { paths });
}

export type MenuCommand = 'add-folder' | 'refresh-folders' | 'tiles-larger' | 'tiles-smaller' | 'undo' | 'show-palette' | 'show-shortcuts';

/** Commandes de la barre de menus propres à MetaMap (Fichier > Ajouter un dossier…). */
export function onMenuCommand(handler: (command: MenuCommand) => void): () => void {
  let unlisten: (() => void) | null = null;
  let disposed = false;
  void listen<MenuCommand>('menu', (event) => handler(event.payload)).then((stop) => {
    if (disposed) stop();
    else unlisten = stop;
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/** Plein écran de la fenêtre de l'application (visionneuse, diaporama). */
export function setWindowFullscreen(on: boolean): Promise<void> {
  return getCurrentWindow().setFullscreen(on);
}

export function isWindowFullscreen(): Promise<boolean> {
  return getCurrentWindow().isFullscreen();
}

/** Prévient à chaque redimensionnement de la fenêtre (entrée ou sortie du plein écran comprises). */
export function onWindowResized(handler: () => void): () => void {
  let unlisten: (() => void) | null = null;
  let disposed = false;
  void getCurrentWindow()
    .onResized(() => handler())
    .then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/** Enregistre un texte (export CSV…) là où l'utilisateur le choisit ; renvoie le chemin, ou null si l'on annule. */
export function saveTextFile(options: { title: string; fileName: string; filterName: string; extension: string; contents: string }): Promise<string | null> {
  return invoke<string | null>('save_text_file', options);
}
