import type { FilesToSort, SortedFile } from '../platform/desktop';
import type { MediaItem } from '../types';
import { isScreenshotName } from './metadataParsers';
import { familyOf } from './organize/fileNames';

/**
 * Onglet Ménage : fichiers qu'on peut vouloir supprimer, par sorte. MetaMap ne fait que les réunir :
 * rien n'est coché d'avance ni mis à la corbeille tout seul.
 *
 * Photos floues, fichiers illisibles et documents viennent de l'analyse (application Mac) ; le reste,
 * des informations déjà lues dans les fichiers.
 */

export type CleanupId = 'duplicates' | 'blurry' | 'unreadable' | 'heavy' | 'short' | 'small' | 'documents';
/** Sortes montrées en galerie (les doublons et les illisibles ont leur propre page). */
export type CleanupGalleryId = Exclude<CleanupId, 'duplicates' | 'unreadable'>;

export type BlurLevel = 'strong' | 'medium' | 'slight';

/**
 * Netteté sous laquelle une photo est proposée, d'après 26 photos nettes floutées exprès (essai
 * `nettete_mesuree`, src-tauri/src/vision.rs). Pour une photo ramenée à 1 536 pixels, un flou de 3 pixels
 * donne 3 à 5 le plus souvent, de 2 pixels 3 à 8, de 1 pixel 6 à 15 ; nettes, elles sont toutes au-dessus
 * de 22. Le Mac n'envoie que les fichiers sous le dernier seuil (MAYBE_BLURRED, analysis_store.rs).
 */
export const BLUR_LIMITS: Record<BlurLevel, number> = { strong: 4.5, medium: 8, slight: 14 };

export const HEAVY_BYTES = 100_000_000;
export const SHORT_SECONDS = 2;
/** Moins de 0,15 million de pixels : 400 × 375, une vignette ou une icône. */
export const SMALL_PIXELS = 150_000;

export const CLEANUP_LABELS: Record<CleanupId, { title: string; summary: string; about: string }> = {
  duplicates: { title: 'Doublons', summary: 'La même photo ou vidéo, enregistrée plusieurs fois.', about: '' },
  blurry: {
    title: 'Photos et vidéos floues',
    summary: 'Bougées ou mal mises au point, de la plus floue à la moins floue.',
    about: 'MetaMap peut se tromper : un ciel, un mur ou un fond volontairement flou se ressemblent. Une vidéo est jugée sur une seule image. Regardez avant de supprimer.',
  },
  unreadable: {
    title: 'Fichiers illisibles',
    summary: 'Fichiers vides, abîmés ou d’un format que macOS ne connaît pas.',
    about: '',
  },
  heavy: { title: 'Fichiers lourds', summary: 'Plus de 100 Mo, du plus lourd au plus léger.', about: 'Les fichiers de plus de 100 Mo, du plus lourd au plus léger.' },
  short: {
    title: 'Vidéos très courtes',
    summary: 'Moins de deux secondes, souvent filmées par erreur.',
    about: 'Les vidéos de moins de deux secondes, sauf celles qui vont avec une photo (Live Photo).',
  },
  small: {
    title: 'Très petites images',
    summary: 'Vignettes, icônes et logos.',
    about: 'Les images de moins de 0,15 million de pixels, sans les captures d’écran, de la plus petite à la plus grande.',
  },
  documents: {
    title: 'Reçus, notes et papiers',
    summary: 'Photos utiles sur le moment, dont on n’a souvent plus besoin.',
    about: 'Ce que macOS reconnaît comme une image utilitaire : tickets, notes, documents, écrans. Du plus ancien au plus récent.',
  },
};

export const EMPTY_FILES: FilesToSort = { blurry: [], unreadable: [], documents: [] };

/** Éléments de la liste, dans son ordre ; un fichier modifié depuis l'analyse n'est plus concerné. */
export function matchFiles(files: readonly SortedFile[], byPath: ReadonlyMap<string, MediaItem>): MediaItem[] {
  return files.flatMap(({ path, size, modified }) => {
    const item = byPath.get(path);
    return item && item.size === size && Math.trunc(item.file.lastModified) === modified ? [item] : [];
  });
}

export const itemsByPath = (items: readonly MediaItem[]): Map<string, MediaItem> =>
  new Map(items.flatMap((item): Array<[string, MediaItem]> => (item.file.path ? [[item.file.path, item]] : [])));

/** Identifiants des fichiers illisibles : vides, ou que macOS n'a pas su ouvrir. */
export function unreadableIds(items: readonly MediaItem[], unreadable: readonly SortedFile[]): Set<string> {
  const ids = new Set(items.filter((item) => item.size === 0).map((item) => item.id));
  if (unreadable.length > 0) for (const item of matchFiles(unreadable, itemsByPath(items))) ids.add(item.id);
  return ids;
}

export interface CleanupContext {
  files: FilesToSort;
  blur: BlurLevel;
  /** Éléments que l'utilisateur veut garder : plus jamais proposés. */
  kept: ReadonlySet<string>;
}

/** Éléments de chaque sorte, parmi ceux de la galerie. */
export function sortForCleanup(items: readonly MediaItem[], { files, blur, kept }: CleanupContext): Record<CleanupGalleryId, MediaItem[]> {
  const candidates = items.filter((item) => !kept.has(item.id));
  const byPath = itemsByPath(files.blurry.length + files.documents.length > 0 ? candidates : []);
  const photos = new Set(items.filter((item) => item.kind === 'image').map((item) => `${item.dir}/${familyOf(item.name)}`));
  const bySize = (a: MediaItem, b: MediaItem) => b.size - a.size;
  const pixels = (item: MediaItem) => item.width * item.height;
  return {
    blurry: matchFiles(
      files.blurry.filter(({ sharpness }) => sharpness < BLUR_LIMITS[blur]),
      byPath,
    ),
    heavy: candidates.filter((item) => item.size >= HEAVY_BYTES).sort(bySize),
    short: candidates
      .filter((item) => item.kind === 'video' && item.duration !== undefined && item.duration > 0 && item.duration < SHORT_SECONDS && !photos.has(`${item.dir}/${familyOf(item.name)}`))
      .sort((a, b) => a.duration! - b.duration!),
    small: candidates.filter((item) => item.kind === 'image' && pixels(item) > 0 && pixels(item) < SMALL_PIXELS && !isScreenshotName(item.name)).sort((a, b) => pixels(a) - pixels(b)),
    documents: matchFiles(files.documents, byPath).sort((a, b) => a.date.getTime() - b.date.getTime()),
  };
}
