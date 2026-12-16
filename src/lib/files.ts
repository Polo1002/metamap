import type { MediaKind, SourceFile } from '../types';
import { fromBrowserFile } from './mediaFile';
import { basename, rootOf } from './paths';

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'gif', 'webp', 'avif', 'heic', 'heif', 'bmp', 'tif', 'tiff']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', '3gp', 'mts', 'm2ts']);

/** Extensions reconnues, pour la lecture des dossiers par l'application Mac. */
export const MEDIA_EXTENSIONS = [...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS];

export const LOOSE_FILES_FOLDER = 'Fichiers déposés';

export function getExtension(name: string): string {
  const index = name.lastIndexOf('.');
  return index <= 0 ? '' : name.slice(index + 1).toLowerCase();
}

export function isHeic(name: string): boolean {
  const ext = getExtension(name);
  return ext === 'heic' || ext === 'heif';
}

/** Type de média d'après le nom (prioritaire, car le type MIME est souvent vide pour HEIC ou MKV) puis le type MIME. */
export function detectKind(name: string, mimeType = ''): MediaKind | null {
  const ext = getExtension(name);
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (mimeType === 'image/svg+xml') return null;
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  return null;
}

/**
 * Ignore les fichiers et dossiers cachés : « ._IMG_0001.JPG » (fichiers AppleDouble créés par macOS
 * sur les disques externes), « .thumbnails », « .Trashes », etc.
 */
export function isHiddenPath(path: string): boolean {
  return path.split('/').some((segment) => segment.startsWith('.'));
}

export function isMediaSource(source: SourceFile): boolean {
  return !isHiddenPath(source.path) && detectKind(source.file.name, source.file.type) !== null;
}

/** Fichiers venant d'un champ <input webkitdirectory>. */
export function fromFileList(list: FileList | File[]): SourceFile[] {
  return Array.from(list, (file) => ({ file: fromBrowserFile(file), path: file.webkitRelativePath || file.name }));
}

/** Regroupe les fichiers par dossier racine ; les fichiers isolés vont dans « Fichiers déposés ». */
export function groupByRoot(sources: SourceFile[]): Map<string, SourceFile[]> {
  const groups = new Map<string, SourceFile[]>();
  for (const source of sources) {
    const hasFolder = source.path.includes('/');
    const root = hasFolder ? rootOf(source.path) : LOOSE_FILES_FOLDER;
    const path = hasFolder ? source.path : `${LOOSE_FILES_FOLDER}/${basename(source.path)}`;
    const group = groups.get(root) ?? [];
    group.push({ file: source.file, path });
    groups.set(root, group);
  }
  return groups;
}

function readAllEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const entries: FileSystemEntry[] = [];
    // readEntries renvoie les entrées par paquets (100 dans Chrome) : on lit jusqu'à obtenir un paquet vide.
    const readBatch = () => {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          resolve(entries);
        } else {
          entries.push(...batch);
          readBatch();
        }
      }, reject);
    };
    readBatch();
  });
}

function entryToFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function walkEntry(entry: FileSystemEntry, prefix: string, out: SourceFile[]): Promise<void> {
  const path = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.name.startsWith('.')) return;
  if (entry.isFile) {
    try {
      out.push({ file: fromBrowserFile(await entryToFile(entry as FileSystemFileEntry)), path });
    } catch {
      // Fichier illisible (droits, lien cassé) : on l'ignore.
    }
  } else if (entry.isDirectory) {
    const children = await readAllEntries((entry as FileSystemDirectoryEntry).createReader());
    for (const child of children) await walkEntry(child, path, out);
  }
}

/** Fichiers et dossiers glissés-déposés sur la fenêtre. */
export async function fromDataTransfer(dataTransfer: DataTransfer): Promise<SourceFile[]> {
  // Les entrées doivent être récupérées de façon synchrone, avant le premier await.
  const entries = Array.from(dataTransfer.items)
    .filter((item) => item.kind === 'file')
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry));

  if (entries.length === 0) return fromFileList(dataTransfer.files);

  const out: SourceFile[] = [];
  for (const entry of entries) await walkEntry(entry, '', out);
  return out;
}
