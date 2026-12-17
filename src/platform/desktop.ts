import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { MEDIA_EXTENSIONS } from '../lib/files';
import { mimeTypeOf, type MediaFile } from '../lib/mediaFile';
import { basename } from '../lib/paths';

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
  files: ScannedFile[];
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

/** Met les fichiers dans la Corbeille du Mac. Renvoie, pour chaque chemin, l'erreur éventuelle. */
export function moveToMacTrash(paths: string[]): Promise<Array<{ path: string; error: string | null }>> {
  return invoke('move_to_trash', { paths });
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

/** Adresse de la vignette fabriquée par macOS ; la date de modification évite de resservir une ancienne vignette. */
export function nativeThumbnailUrl(path: string, size: number, version: number): string {
  return `${convertFileSrc(path, 'thumb')}?size=${Math.round(size)}&v=${Math.round(version)}`;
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

export type MenuCommand = 'add-folder' | 'refresh-folders';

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
