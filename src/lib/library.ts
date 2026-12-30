import type { CoreViewId, MediaItem, SortOption, SourceFile } from '../types';
import { formatMonth, monthKey, normalizeText } from './format';
import { cameraLabel, isScreenshotName } from './metadataParsers';
import { dirname, isUnder, rootOf } from './paths';
import type { Need } from './searchQuery';
import { singular } from './words';

// ---------------------------------------------------------------------------
// Qualité
// ---------------------------------------------------------------------------

export type Quality = '8k' | '4k' | 'below-4k';

/** 8K : au moins 7680 px sur le grand côté ; 4K : au moins 3500 px (seuil de la première version). */
export function qualityOf(item: Pick<MediaItem, 'width' | 'height'>): Quality | null {
  const longSide = Math.max(item.width, item.height);
  if (!longSide) return null;
  if (longSide >= 7680) return '8k';
  if (longSide >= 3500) return '4k';
  return 'below-4k';
}

export const FEW_METADATA_THRESHOLD = 10;

export const hasLocation = (item: Pick<MediaItem, 'lat' | 'lon'>) => item.lat !== undefined && item.lon !== undefined;

export function megapixels(item: Pick<MediaItem, 'width' | 'height'>): number {
  return Math.round((item.width * item.height) / 100_000) / 10;
}

// ---------------------------------------------------------------------------
// Vues
// ---------------------------------------------------------------------------

const THIRTY_DAYS_MS = 30 * 24 * 3600 * 1000;

export interface ViewContext {
  favorites: ReadonlySet<string>;
  albumIds?: ReadonlySet<string>;
  now?: number;
}

/** Éléments d'une vue, à partir des éléments visibles hors corbeille. */
export function filterByView(items: MediaItem[], view: CoreViewId | 'album', context: ViewContext): MediaItem[] {
  switch (view) {
    case 'photos':
      return items.filter((item) => item.kind === 'image');
    case 'videos':
      return items.filter((item) => item.kind === 'video');
    case 'favorites':
      return items.filter((item) => context.favorites.has(item.id));
    case 'screenshots':
      return items.filter((item) => isScreenshotName(item.name));
    case 'places':
      return items.filter(hasLocation);
    case 'recent': {
      const now = context.now ?? Date.now();
      return items.filter((item) => now - item.date.getTime() <= THIRTY_DAYS_MS);
    }
    case 'album':
      return context.albumIds ? items.filter((item) => context.albumIds!.has(item.id)) : [];
    default:
      return items;
  }
}

// ---------------------------------------------------------------------------
// Recherche
// ---------------------------------------------------------------------------

const searchIndex = new WeakMap<MediaItem, string>();

function searchableText(item: MediaItem): string {
  let text = searchIndex.get(item);
  if (text === undefined) {
    const parts = [
      item.id,
      item.ext,
      formatMonth(item.date),
      String(item.date.getFullYear()),
      cameraLabel(item.make, item.model) ?? '',
      item.lens ?? '',
      item.settings.join(' '),
      item.description ?? '',
      item.kind === 'video' ? 'vidéos videos' : 'photos images',
      item.width && item.height ? `${item.width}x${item.height} ${megapixels(item)} mpx ${megapixels(item)}mpx` : '',
    ];
    text = normalizeText(parts.join(' '));
    searchIndex.set(item, text);
  }
  return text;
}

/** Réponses de l'analyse des photos : pour chaque demande (`Need.key`), les chemins trouvés. */
export type ContentMatches = ReadonlyMap<string, ReadonlySet<string>>;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Les informations d'un fichier répondent-elles à la demande ? Un mot se cherche partout (« 0012 »
 * trouve IMG_0012), sauf celui d'un contenu connu : « mer » ne doit pas trouver « Numérique ».
 */
function informationTest({ words, whole }: Need): (text: string) => boolean {
  if (!whole) return (text) => words.every((word) => text.includes(word));
  const tests = words.map((word) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${escapeRegExp(word)}|${escapeRegExp(singular(word))}[sx]?)(?:$|[^\\p{L}\\p{N}])`, 'u'));
  return (text) => tests.every((test) => test.test(text));
}

/**
 * Chaque demande doit être satisfaite, par les informations du fichier (nom, dossier, mois, appareil,
 * réglages, dimensions…) ou par ce que l'analyse a vu et lu dans la photo.
 */
export function searchItems(items: MediaItem[], needs: readonly Need[], found?: ContentMatches): MediaItem[] {
  if (needs.length === 0) return items;
  const tests = needs.map((need) => ({ key: need.key, matches: informationTest(need) }));
  return items.filter((item) => {
    const text = searchableText(item);
    const { path } = item.file;
    return tests.every(({ key, matches }) => matches(text) || (path !== null && found?.get(key)?.has(path)));
  });
}

// ---------------------------------------------------------------------------
// Tri et regroupement
// ---------------------------------------------------------------------------

const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });
const byDateDesc = (a: MediaItem, b: MediaItem) => b.date.getTime() - a.date.getTime() || collator.compare(a.id, b.id);

export function sortItems(items: MediaItem[], sort: SortOption): MediaItem[] {
  const sorted = [...items];
  switch (sort) {
    case 'date-asc':
      return sorted.sort((a, b) => a.date.getTime() - b.date.getTime() || collator.compare(a.id, b.id));
    case 'name-asc':
      return sorted.sort((a, b) => collator.compare(a.name, b.name));
    case 'name-desc':
      return sorted.sort((a, b) => collator.compare(b.name, a.name));
    case 'size-desc':
      return sorted.sort((a, b) => b.size - a.size);
    case 'size-asc':
      return sorted.sort((a, b) => a.size - b.size);
    case 'camera':
      return sorted.sort((a, b) => {
        const ca = cameraLabel(a.make, a.model);
        const cb = cameraLabel(b.make, b.model);
        if (ca && !cb) return -1;
        if (!ca && cb) return 1;
        return collator.compare(ca ?? '', cb ?? '') || byDateDesc(a, b);
      });
    case 'location':
      return sorted.sort((a, b) => {
        if (hasLocation(a) && !hasLocation(b)) return -1;
        if (!hasLocation(a) && hasLocation(b)) return 1;
        return (b.lat ?? 0) - (a.lat ?? 0) || (a.lon ?? 0) - (b.lon ?? 0) || byDateDesc(a, b);
      });
    case 'type':
      return sorted.sort((a, b) => collator.compare(a.ext, b.ext) || byDateDesc(a, b));
    case 'date-desc':
    default:
      return sorted.sort(byDateDesc);
  }
}

export interface ItemGroup {
  key: string;
  label: string | null;
  items: MediaItem[];
}

/**
 * Regroupe des éléments déjà triés en sections consécutives (l'ordre d'affichage reste celui du tri) :
 * par mois pour les tris par date, par appareil ou par format pour les tris correspondants.
 */
export function groupItems(items: MediaItem[], sort: SortOption): ItemGroup[] {
  let keyOf: ((item: MediaItem) => string) | null = null;
  let labelOf: (item: MediaItem) => string = () => '';

  if (sort === 'date-desc' || sort === 'date-asc') {
    keyOf = (item) => monthKey(item.date);
    labelOf = (item) => formatMonth(item.date);
  } else if (sort === 'camera') {
    keyOf = (item) => cameraLabel(item.make, item.model) ?? '';
    labelOf = (item) => cameraLabel(item.make, item.model) ?? 'Appareil inconnu';
  } else if (sort === 'type') {
    keyOf = (item) => item.ext;
    labelOf = (item) => (item.ext ? item.ext.toUpperCase() : 'Sans extension');
  }

  if (!keyOf) return items.length > 0 ? [{ key: 'all', label: null, items }] : [];

  const groups: ItemGroup[] = [];
  let current: ItemGroup | null = null;
  for (const item of items) {
    const key = keyOf(item);
    if (!current || current.key !== key) {
      current = { key, label: labelOf(item), items: [] };
      groups.push(current);
    }
    current.items.push(item);
  }
  // Clés uniques même si un groupe revient (cas impossible avec un tri cohérent, mais sans risque).
  const seen = new Map<string, number>();
  for (const group of groups) {
    const count = seen.get(group.key) ?? 0;
    seen.set(group.key, count + 1);
    if (count > 0) group.key = `${group.key}#${count}`;
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Dossiers
// ---------------------------------------------------------------------------

export interface FolderNode {
  path: string;
  name: string;
  count: number;
  size: number;
  children: FolderNode[];
}

/** Arborescence des dossiers à partir des chemins des éléments, avec le total de chaque dossier. */
export function buildFolderTree(items: MediaItem[]): FolderNode[] {
  const nodes = new Map<string, FolderNode>();
  const roots: FolderNode[] = [];

  const ensure = (path: string): FolderNode => {
    let node = nodes.get(path);
    if (!node) {
      node = { path, name: path.slice(path.lastIndexOf('/') + 1), count: 0, size: 0, children: [] };
      nodes.set(path, node);
      const parent = dirname(path);
      if (parent) ensure(parent).children.push(node);
      else roots.push(node);
    }
    return node;
  };

  for (const item of items) {
    let path = item.dir || item.root;
    while (path) {
      const node = ensure(path);
      node.count += 1;
      node.size += item.size;
      path = dirname(path);
    }
  }

  const sortTree = (list: FolderNode[]) => {
    list.sort((a, b) => collator.compare(a.name, b.name));
    for (const node of list) sortTree(node.children);
  };
  sortTree(roots);
  return roots;
}

// ---------------------------------------------------------------------------
// Planification d'un import
// ---------------------------------------------------------------------------

export interface ImportPlan {
  /** Dossier racine de la bibliothèque concerné. */
  root: string;
  /** Dossier (racine ou sous-dossier) rechargé par cet import. */
  dir: string;
  /** Fichiers avec leur chemin complet dans la bibliothèque. */
  sources: SourceFile[];
  /** new : dossier inconnu ; changed : dossier connu dont le contenu a changé ; unchanged : rien à faire. */
  status: 'new' | 'changed' | 'unchanged';
}

const signature = (name: string, size: number) => `${name}|${size}`;

/**
 * Situe un dossier choisi par rapport à la bibliothèque. Le navigateur ne donne que le chemin relatif
 * au dossier choisi : si l'utilisateur rouvre un sous-dossier (« 2023 ») d'un dossier déjà chargé
 * (« Photos »), on le retrouve grâce aux fichiers identiques (même nom et même taille).
 */
export function planImport(sources: SourceFile[], existing: MediaItem[], knownRoots: ReadonlySet<string>): ImportPlan | null {
  if (sources.length === 0) return null;
  const selectedRoot = rootOf(sources[0].path);

  const bySignature = new Map<string, MediaItem[]>();
  for (const item of existing) {
    const key = signature(item.name, item.size);
    const list = bySignature.get(key);
    if (list) list.push(item);
    else bySignature.set(key, [item]);
  }

  let prefix: string | null = null;
  for (const source of sources) {
    const candidates = bySignature.get(signature(source.file.name, source.file.size));
    const match = candidates?.find((item) => item.id === source.path || item.id.endsWith(`/${source.path}`));
    if (match) {
      prefix = match.id.slice(0, match.id.length - source.path.length);
      break;
    }
  }

  if (prefix === null && knownRoots.has(selectedRoot)) prefix = '';

  const dir = (prefix ?? '') + selectedRoot;
  const normalized = prefix ? sources.map((source) => ({ file: source.file, path: prefix + source.path })) : sources;
  const root = rootOf(dir);

  if (prefix === null) return { root, dir, sources: normalized, status: 'new' };

  return { root, dir, sources: normalized, status: sameContent(existing, dir, normalized) ? 'unchanged' : 'changed' };
}

/**
 * Fichiers trouvés dans un dossier, complétés par les éléments déjà connus des sous-dossiers que le
 * Mac n'a pas pu lire (`unreadable`) : leur contenu est inconnu, pas supprimé.
 */
export function keepUnreadable(sources: SourceFile[], existing: MediaItem[], unreadable: readonly string[]): SourceFile[] {
  if (unreadable.length === 0) return sources;
  const found = new Set(sources.map((source) => source.path));
  const kept = existing.filter((item) => !found.has(item.id) && unreadable.some((dir) => isUnder(item.id, dir)));
  return [...sources, ...kept.map((item) => ({ path: item.id, file: item.file }))];
}

/** Les éléments chargés sous `dir` correspondent-ils exactement à ces fichiers (mêmes tailles et dates) ? */
function sameContent(existing: MediaItem[], dir: string, sources: SourceFile[]): boolean {
  const current = existing.filter((item) => isUnder(item.id, dir));
  const currentById = new Map(current.map((item) => [item.id, item]));
  return (
    current.length === sources.length &&
    sources.every((source) => {
      const item = currentById.get(source.path);
      return item !== undefined && item.size === source.file.size && item.lastModified === source.file.lastModified;
    })
  );
}

/**
 * Application Mac : l'emplacement exact du dossier est connu, il n'y a rien à deviner.
 * `dir` est le chemin du dossier dans la bibliothèque (« Photos » ou « Photos/2023 »).
 */
export function planFolderImport(sources: SourceFile[], existing: MediaItem[], dir: string): ImportPlan {
  const known = existing.some((item) => isUnder(item.id, dir));
  const status = !known ? 'new' : sameContent(existing, dir, sources) ? 'unchanged' : 'changed';
  return { root: rootOf(dir), dir, sources, status };
}
