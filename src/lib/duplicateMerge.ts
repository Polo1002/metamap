import type { Album, MediaItem } from '../types';
import { isPlausibleMoment } from './clocks';
import type { DuplicateGroup } from './duplicates';
import { formatLongDate } from './format';
import type { ManualPlace, ManualPlaces } from './manualPlaces';
import { dateFromName } from './organize/fileNames';

/**
 * Ce que la copie gardée reprend des autres avant qu'elles aillent à la corbeille. Les copies exactes ont
 * les mêmes informations à l'intérieur du fichier ; seul ce qui est rangé à côté peut différer : favori,
 * albums, lieu ajouté à la main, dates du fichier, étiquettes et commentaires du Finder, fichiers
 * d'informations (« .xmp », « .aae », « .json »).
 *
 * Quand deux copies se contredisent, rien n'est choisi à la place de l'utilisateur : le groupe est signalé.
 */

/** Date exacte d'un fichier (les millisecondes de JavaScript l'arrondiraient). */
export interface FileDate {
  seconds: number;
  nanos: number;
}

/** Ce que macOS garde à côté du contenu d'un fichier. */
export interface CopyDetails {
  created: FileDate | null;
  modified: FileDate;
  /** Étiquettes et commentaires : nom, et empreinte de la valeur. */
  marks: Record<string, string>;
}

export interface CopyFacts {
  /** Null : fichier devenu illisible, ou version web. */
  details: CopyDetails | null;
  /** Empreintes des fichiers d'informations rangés à côté de cette copie. */
  companions: readonly string[];
}

/** Pourquoi un groupe demande un choix. */
export type MergeConflict = 'different' | 'places' | 'marks' | 'companions' | 'unreadable';

export interface MergePlan {
  key: string;
  keeper: MediaItem;
  extras: MediaItem[];
  /** La copie gardée devient un favori. */
  favorite: boolean;
  /** Albums où la copie gardée entre. */
  albums: Album[];
  place: ManualPlace | null;
  /** Nouvelles dates du fichier gardé ; null : inchangées. */
  modified: FileDate | null;
  created: FileDate | null;
  /** Étiquettes à reprendre d'une autre copie. */
  marks: Array<{ from: MediaItem; name: string }>;
  conflicts: MergeConflict[];
}

export interface MergeContext {
  favorites: ReadonlySet<string>;
  /** Albums de chaque élément (voir `albumsByItem`). */
  albums: ReadonlyMap<string, readonly Album[]>;
  places: Readonly<ManualPlaces>;
  facts: ReadonlyMap<string, CopyFacts>;
  /** Groupes (`key`) dont les fichiers ne sont pas tous identiques, une fois comparés en entier. */
  different?: ReadonlySet<string>;
  /** Application Mac : les dates et les étiquettes des fichiers sont connues. */
  desktop: boolean;
  now?: Date;
}

export function albumsByItem(albums: readonly Album[]): Map<string, Album[]> {
  const found = new Map<string, Album[]>();
  for (const album of albums) {
    for (const id of album.mediaIds) found.set(id, [...(found.get(id) ?? []), album]);
  }
  return found;
}

const HOUR_MS = 3_600_000;
/** Les clés et cartes en FAT32 arrondissent les dates à deux secondes. */
const SAME_DATE_MS = 2000;
/** Deux lieux ajoutés à moins d'un kilomètre désignent le même endroit. */
const SAME_PLACE_KM = 1;

export const msOf = ({ seconds, nanos }: FileDate) => seconds * 1000 + nanos / 1e6;
const fileDateOf = (date: Date): FileDate => ({ seconds: Math.floor(date.getTime() / 1000), nanos: (date.getTime() % 1000) * 1e6 });
const oldest = (dates: readonly FileDate[]) => dates.reduce<FileDate | null>((best, date) => (best === null || msOf(date) < msOf(best) ? date : best), null);

/**
 * Dates à donner au fichier gardé : les plus anciennes parmi les copies, sans les fausses (1er janvier
 * 1980, horloge non réglée, avant la prise de vue). Sans date de prise de vue, un nom comme
 * « IMG-20190420-WA0001 » compte aussi, s'il est plus ancien d'au moins un jour.
 */
export function datesToKeep(copies: ReadonlyArray<{ item: MediaItem; details: CopyDetails }>, kept: CopyDetails, now: Date): Pick<MergePlan, 'modified' | 'created'> {
  const shot = copies.find(({ item }) => item.hasCaptureDate && isPlausibleMoment(item.date, now))?.item.date.getTime();
  // Un jour de marge : l'heure de l'appareil n'a pas toujours de fuseau horaire.
  const floor = shot === undefined ? -Infinity : shot - 24 * HOUR_MS;
  const usable = (date: FileDate | null): date is FileDate => date !== null && isPlausibleMoment(new Date(msOf(date)), now) && msOf(date) >= floor;

  let modified = oldest(copies.map(({ details }) => details.modified).filter(usable));
  if (shot === undefined) {
    const named = oldest(copies.flatMap(({ item }) => dateFromName(item.name, now) ?? []).map(fileDateOf));
    // L'heure du nom est souvent absente (midi) : un fichier daté du même jour est plus précis.
    if (named && usable(named) && (modified === null || msOf(named) < msOf(modified) - 36 * HOUR_MS)) modified = named;
  }
  if (modified === null) return { modified: null, created: null };
  const created = oldest([modified, ...copies.map(({ details }) => details.created).filter(usable)]);
  const changes = (wanted: FileDate | null, current: FileDate | null) => (wanted && current && Math.abs(msOf(wanted) - msOf(current)) > SAME_DATE_MS ? wanted : null);
  return { modified: changes(modified, kept.modified), created: changes(created, kept.created) };
}

function distanceKm(a: ManualPlace, b: ManualPlace): number {
  const radians = Math.PI / 180;
  const x = (((b.lon - a.lon + 540) % 360) - 180) * radians * Math.cos(((a.lat + b.lat) / 2) * radians);
  return Math.hypot(x, (b.lat - a.lat) * radians) * 6371;
}

/** Étiquettes et commentaires du Finder, provenance… mais pas les notes internes de macOS. */
const isUserMark = (name: string) => name.startsWith('com.apple.metadata:') && !/kMDLabel_|backup_excludeItem|kMDItemDownloadedDate/.test(name);
/** Ce que l'utilisateur a écrit lui-même : deux valeurs différentes ne se choisissent pas à sa place. */
const isWrittenByUser = (name: string) => /UserTags|FinderComment/.test(name);

/** `keeper` : copie choisie par l'utilisateur, ou proposée par `pickKeeper`. */
export function planMerge(group: DuplicateGroup, keeper: MediaItem, { favorites, albums, places, facts, different, desktop, now = new Date() }: MergeContext): MergePlan {
  const extras = group.items.filter((item) => item.id !== keeper.id);
  const conflicts = new Set<MergeConflict>();
  if (different?.has(group.key)) conflicts.add('different');

  const added = [keeper, ...extras].flatMap((item) => places[item.id] ?? []);
  if (added.some((place) => distanceKm(place, added[0]) > SAME_PLACE_KM)) conflicts.add('places');

  const plan: MergePlan = {
    key: group.key,
    keeper,
    extras,
    favorite: !favorites.has(keeper.id) && extras.some((item) => favorites.has(item.id)),
    albums: [...new Set(extras.flatMap((item) => albums.get(item.id) ?? []))].filter((album) => !albums.get(keeper.id)?.includes(album)),
    place: places[keeper.id] ? null : (added[0] ?? null),
    modified: null,
    created: null,
    marks: [],
    conflicts: [],
  };

  if (desktop) {
    const kept = facts.get(keeper.id);
    const copies = group.items.flatMap((item) => {
      const details = facts.get(item.id)?.details;
      return details ? [{ item, details }] : [];
    });
    if (!kept?.details || copies.length < group.items.length) conflicts.add('unreadable');
    else {
      Object.assign(plan, datesToKeep(copies, kept.details, now));
      const own = new Map(Object.entries(kept.details.marks));
      for (const { item, details } of copies) {
        for (const [name, value] of Object.entries(details.marks)) {
          if (!isUserMark(name)) continue;
          const current = own.get(name);
          if (current === undefined) {
            own.set(name, value);
            plan.marks.push({ from: item, name });
          } else if (current !== value && isWrittenByUser(name)) conflicts.add('marks');
        }
      }
      const beside = new Set(kept.companions);
      if (extras.some((item) => facts.get(item.id)?.companions.some((print) => !beside.has(print)))) conflicts.add('companions');
    }
  }
  plan.conflicts = [...conflicts];
  return plan;
}

/** Ce que la copie gardée reprend des autres, en clair ; vide si elle a déjà tout. */
export function describeMerge(plan: MergePlan): string[] {
  const written = plan.marks.some(({ name }) => isWrittenByUser(name));
  return [
    plan.favorite && 'favori',
    ...plan.albums.map((album) => `album « ${album.name} »`),
    plan.place && 'lieu ajouté',
    written && 'étiquettes du Finder',
    plan.modified ? `date du ${formatLongDate(new Date(msOf(plan.modified)))}` : plan.created && 'date de création',
  ].filter((text): text is string => typeof text === 'string');
}

export const CONFLICT_TEXTS: Record<MergeConflict, string> = {
  different: 'Comparés en entier, ces fichiers ne sont pas tous identiques : MetaMap les garde tous.',
  places: 'Deux copies ont des lieux ajoutés différents : celui de la copie gardée restera.',
  marks: 'Les étiquettes ou les commentaires du Finder diffèrent : ceux de la copie gardée resteront.',
  companions: 'Une autre copie a son propre fichier d’informations (.xmp, .aae ou .json), que la copie gardée n’a pas.',
  unreadable: 'Une copie n’a pas pu être relue : son disque est peut-être débranché.',
};
