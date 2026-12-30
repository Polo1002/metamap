import type { MediaItem } from '../../types';
import { dayKey, isPlausibleMoment } from '../clocks';
import { basename, dirname, isUnder } from '../paths';
import { nearCity, nearestCity, type CityIndex } from '../places';
import { companionFamily, dateFromName, familyOf, fold, isCompanion, isFolderFile, isPhotoOrVideo, safeFolderText } from './fileNames';
import { filmingDate, type Sighting } from './filmingDate';
import type { FolderNames } from './reserved';

/**
 * Prépare le rangement d'un dossier réservé aux photos : quels fichiers vont où. Rien n'est déplacé
 * ici. Les noms de fichiers ne changent jamais, et les noms de dossiers se lisent partout :
 * « 2026/2026-12/2026-12-28 Corbeil-Essonnes ». Les jours où il y a peu de photos restent dans le
 * dossier du mois, « 2026/2026-12 ».
 */

/** day : un dossier par mois, avec ses jours dedans ; month : les mois seulement. */
export type OrganizeMode = 'day' | 'month';

/** En dessous, un jour n'a pas son propre dossier : ses photos vont dans celui du mois. */
export const MIN_DAY_SHOTS = 6;
/** Au-delà de cette distance, la ville la plus proche ne dit plus où la photo a été prise. */
const MAX_PLACE_KM = 30;
/** Une deuxième ville est nommée si elle compte au moins pour cette part des photos situées. */
const SECOND_PLACE_SHARE = 0.3;
/** Des fichiers de même nom pris à plus d'un jour d'écart ne sont pas la même prise. */
const SAME_SHOT_MS = 86_400_000;

/**
 * noDate : aucune date sûre ; unread : pas lu par MetaMap ; clash : nom déjà pris à l'arrivée ;
 * differ : même nom, dates différentes ; hidden : dossier d'arrivée masqué dans MetaMap ;
 * orphan : informations sur une photo qui n'est pas là.
 */
export type StayReason = 'noDate' | 'unread' | 'clash' | 'differ' | 'hidden' | 'orphan';

export interface PlannedFile {
  /** Chemins relatifs au dossier rangé. */
  from: string;
  to: string;
  size?: number;
  modified?: number;
}

export interface PlannedFolder {
  /** « 2026-12-28 », ou « 2026-12 » : sert aussi à retrouver le nom choisi par l'utilisateur. */
  key: string;
  year: string;
  /** « 2026-12 » */
  month: string;
  /** Texte après la date (lieu, ou nom choisi) ; vide s'il n'y en a pas. */
  title: string;
  rel: string;
  /** Dossier déjà présent pour ce jour, sous ce nom : les photos l'y rejoignent. */
  existing: boolean;
  /** Fichiers liés, à déplacer ensemble. */
  groups: PlannedFile[][];
  files: number;
}

export interface KeptFolder {
  rel: string;
  media: number;
}

export interface OrganizePlan {
  folders: PlannedFolder[];
  /** Dossiers que l'utilisateur a nommés : laissés tels quels, sauf s'il les choisit. */
  kept: KeptFolder[];
  staying: Record<StayReason, string[]>;
  /** Fichiers déjà à leur place. */
  inPlace: number;
  files: number;
}

export interface OrganizeInput {
  listing: readonly FolderNames[];
  /** Photos et vidéos lues par MetaMap, par chemin relatif au dossier rangé. */
  items: ReadonlyMap<string, MediaItem>;
  mode: OrganizeMode;
  cities: CityIndex | null;
  /** Dossiers nommés que l'utilisateur veut ranger aussi. */
  included?: ReadonlySet<string>;
  /** Dossiers masqués dans MetaMap : jamais touchés. */
  excluded?: readonly string[];
  /** Noms choisis dans l'aperçu, par clé de dossier. */
  titles?: ReadonlyMap<string, string>;
  now?: Date;
}

const joinRel = (rel: string, name: string) => (rel ? `${rel}/${name}` : name);

/** Dossiers créés par un appareil, un téléphone ou une sauvegarde : leur nom ne dit rien des photos. */
const GENERIC_NAMES = [
  /^dcim$/,
  /^(camera|caméra|appareil photo|camera roll|pellicule)$/,
  /^(photos?|vid[ée]os?|videos?|images?|pictures?|media|médias?|photos? et vid[ée]os?|photos? & vid[ée]os?)$/,
  /^(takeout|google photos|photos (from|de) \d{4})$/,
  /^(nouveau dossier|new folder|untitled folder|dossier sans titre|sans titre)( ?\(?\d+\)?)?$/,
  /^(divers|vrac|autres?|à trier|a trier|import|imports?|à classer|a classer)$/,
  /^(19|20)\d{2}([-_. ]?(0[1-9]|1[0-2])([-_. ]?(0[1-9]|[12]\d|3[01]))?)?( #\d+)?$/, // 2024, 2024-07, 20240714, « 2024-07-14 #2 » (Google Photos)
  /^(0?[1-9]|1[0-2])$/, // mois
];

/**
 * Dossiers des appareils : trois chiffres puis cinq caractères, toujours en majuscules (100APPLE,
 * 101D3200, 100_PANA), ou l'année et le mois sur les iPhone récents (202407__). « 2014ski » et
 * « 100jours » sont des noms choisis par quelqu'un.
 */
const CAMERA_NAMES = [/^(?!(?:19|20)\d{2})\d{3}[A-Z_\d]{5}$/, /^20\d{2}(0[1-9]|1[0-2])_[_a-z]$/];

/** Le nom du dossier a-t-il un sens pour l'utilisateur ? Si oui, on n'y touche pas sans son accord. */
export const isNamedByUser = (name: string) => !CAMERA_NAMES.some((pattern) => pattern.test(name)) && !GENERIC_NAMES.some((pattern) => pattern.test(fold(name)));

/** « 20110618_Séville », « 2012 Noël » : une date, puis un nom. */
const DATED_NAME = /^(19|20)\d{2}(\d{2}){0,2}(?!\d)[^\p{L}]*\p{L}{2}/u;

/** Dossier dont le nom, ou celui d'un dossier parent, dit déjà quand et quoi : le ranger éclaterait un album. */
export const isAlreadySorted = (rel: string) => rel.split('/').some((name) => isNamedByUser(name) && DATED_NAME.test(name.normalize('NFC')));

/**
 * « 2026/2026-07/2026-07-15 Anniversaire », ou directement dans l'année : jour déjà rangé, par
 * MetaMap ou à la main. Il reste où il est, et les nouvelles photos de ce jour l'y rejoignent.
 */
const DAY_FOLDER = /^(\d{4})\/(?:\1-\d{2}\/)?(\1-\d{2}-\d{2}) (.+)$/;

interface Shot {
  dir: string;
  files: string[];
  items: MediaItem[];
  date: Date;
}

/** Date d'une prise : celle de l'appareil, sinon celle du nom. Jamais la date de modification du fichier. */
function dateOf(files: readonly string[], items: ReadonlyMap<string, MediaItem>, localDate: (file: string, item: MediaItem) => Date, now: Date): Date | 'differ' | null {
  const captured = files.flatMap((file) => {
    const item = items.get(file);
    return item?.hasCaptureDate && isPlausibleMoment(item.date, now) ? [{ kind: item.kind, date: localDate(file, item) }] : [];
  });
  if (captured.length > 0) {
    const times = captured.map(({ date }) => date.getTime());
    if (Math.max(...times) - Math.min(...times) > SAME_SHOT_MS) return 'differ';
    return (captured.find(({ kind }) => kind === 'image') ?? captured[0]).date;
  }
  for (const file of files) {
    const date = dateFromName(basename(file), now);
    if (date) return date;
  }
  return null;
}

/** Nom du ou des lieux principaux d'un ensemble de photos ; vide si aucune n'est située. */
export function placeTitle(items: readonly MediaItem[], cities: CityIndex | null): string {
  if (!cities) return '';
  const counts = new Map<number, { label: string; count: number }>();
  let located = 0;
  for (const item of items) {
    if (item.lat === undefined || item.lon === undefined) continue;
    const city = nearestCity(cities, item.lat, item.lon, MAX_PLACE_KM);
    if (!city) continue;
    located += 1;
    const entry = counts.get(city.index) ?? { label: city.outsideKm > 10 ? nearCity(city.name) : city.name, count: 0 };
    entry.count += 1;
    counts.set(city.index, entry);
  }
  const [first, second] = [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'fr'));
  if (!first) return '';
  const both = second && second.count / located >= SECOND_PLACE_SHARE && second.label !== first.label;
  return safeFolderText(both ? `${first.label} et ${second.label.replace(/^Près/, 'près')}` : first.label);
}

export function planOrganize({ listing, items, mode, cities, included = new Set(), excluded = [], titles = new Map(), now = new Date() }: OrganizeInput): OrganizePlan {
  const staying: OrganizePlan['staying'] = { noDate: [], unread: [], clash: [], differ: [], hidden: [], orphan: [] };
  const kept: KeptFolder[] = [];
  const shots: Shot[] = [];
  const sightings: Sighting[] = [];
  for (const { hasCaptureDate, date, lat, lon } of items.values()) if (hasCaptureDate && lat !== undefined && lon !== undefined) sightings.push({ time: date.getTime(), lat, lon });
  sightings.sort((a, b) => a.time - b.time);
  const localDate = (file: string, item: MediaItem) => (item.kind === 'video' ? filmingDate(basename(file), item, sightings, cities, now) : item.date);
  /** Dossier de chaque jour déjà rangé ; s'il y en a plusieurs, le plus fourni. */
  const dayFolders = new Map<string, { rel: string; title: string; media: number }>();
  let inPlace = 0;
  /** Noms présents dans chaque dossier, pour ne jamais viser un nom déjà pris. */
  const taken = new Map<string, Set<string>>();

  for (const folder of [...listing].sort((a, b) => (a.rel < b.rel ? -1 : 1))) {
    // Certains disques distinguent « DCIM » et « dcim » : leurs noms comptent ensemble.
    taken.set(fold(folder.rel), new Set([...(taken.get(fold(folder.rel)) ?? []), ...[...folder.files, ...folder.folders].map(fold)]));
    if (excluded.some((dir) => isUnder(folder.rel, dir))) continue;

    // Un dossier nommé garde aussi ses sous-dossiers (« Mariage/100APPLE »), sauf s'il est choisi.
    const segments = folder.rel ? folder.rel.split('/') : [];
    const owner = segments.map((_, index) => segments.slice(0, index + 1).join('/')).find((rel) => isNamedByUser(basename(rel)) && !included.has(rel));
    const media = folder.files.filter(isPhotoOrVideo);
    const dayFolder = owner === undefined ? null : DAY_FOLDER.exec(owner);
    if (dayFolder) {
      const [rel, , day, title] = dayFolder;
      inPlace += media.length;
      if (folder.rel === rel && media.length > (dayFolders.get(day)?.media ?? 0)) dayFolders.set(day, { rel, title, media: media.length });
      continue;
    }
    if (owner !== undefined) {
      if (media.length === 0) continue;
      const known = kept.find((entry) => entry.rel === owner);
      if (known) known.media += media.length;
      else kept.push({ rel: owner, media: media.length });
      continue;
    }

    const families = new Map<string, string[]>();
    for (const name of media) families.set(familyOf(name), [...(families.get(familyOf(name)) ?? []), name]);
    const mediaFamilies = new Set(families.keys());
    for (const name of folder.files) {
      if (isPhotoOrVideo(name) || isFolderFile(name) || !isCompanion(name, mediaFamilies)) continue;
      const family = companionFamily(name, mediaFamilies);
      if (family === null) staying.orphan.push(joinRel(folder.rel, name));
      else families.get(family)!.push(name);
    }

    for (const names of families.values()) {
      const files = names.map((name) => joinRel(folder.rel, name));
      const read = files.map((file) => items.get(file)).filter((item) => item !== undefined);
      if (read.length === 0) {
        staying.unread.push(...files);
        continue;
      }
      const date = dateOf(files, items, localDate, now);
      if (date === null) staying.noDate.push(...files);
      else if (date === 'differ') staying.differ.push(...files);
      else shots.push({ dir: folder.rel, files, items: read, date });
    }
  }

  const byDay = new Map<string, Shot[]>();
  for (const shot of shots) {
    const key = dayKey(shot.date);
    byDay.set(key, [...(byDay.get(key) ?? []), shot]);
  }
  const byFolder = new Map<string, Shot[]>();
  for (const [day, list] of byDay) {
    const key = mode === 'day' && (list.length >= MIN_DAY_SHOTS || dayFolders.has(day)) ? day : day.slice(0, 7);
    byFolder.set(key, [...(byFolder.get(key) ?? []), ...list]);
  }

  const folders: PlannedFolder[] = [];
  for (const [key, list] of [...byFolder].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // Le lieu nomme un jour ; un mois en compte trop pour qu'un seul nom soit juste.
    const existing = dayFolders.get(key);
    const suggested = key.length === 10 && !existing ? placeTitle(list.flatMap((shot) => shot.items), cities) : '';
    // Le dossier d'un mois qui contient des jours garde son nom simple : les jours suivants doivent le retrouver.
    const container = mode === 'day' && key.length === 7;
    const title = existing?.title ?? (container ? '' : safeFolderText(titles.get(key) ?? suggested));
    const year = key.slice(0, 4);
    const month = key.slice(0, 7);
    const parent = key === month ? year : `${year}/${month}`;
    const rel = existing?.rel ?? `${parent}/${title ? `${key} ${title}` : key}`;
    // Un dossier masqué ferait disparaître les photos de la galerie.
    const hidden = excluded.some((dir) => isUnder(fold(rel), fold(dir)));
    const names = taken.get(fold(rel)) ?? new Set<string>();
    taken.set(fold(rel), names);
    const groups: PlannedFile[][] = [];
    for (const shot of [...list].sort((a, b) => a.date.getTime() - b.date.getTime() || (a.files[0] < b.files[0] ? -1 : 1))) {
      if (fold(shot.dir) === fold(rel)) {
        inPlace += shot.files.length;
        continue;
      }
      if (hidden) {
        staying.hidden.push(...shot.files);
        continue;
      }
      if (shot.files.some((file) => names.has(fold(basename(file))))) {
        staying.clash.push(...shot.files);
        continue;
      }
      for (const file of shot.files) names.add(fold(basename(file)));
      groups.push(
        shot.files.map((from) => {
          const item = items.get(from);
          return { from, to: `${rel}/${basename(from)}`, size: item?.size, modified: item?.lastModified };
        }),
      );
    }
    if (groups.length > 0) folders.push({ key, year, month, title, rel, existing: existing !== undefined, groups, files: groups.reduce((sum, group) => sum + group.length, 0) });
  }

  return { folders, kept, staying, inPlace, files: folders.reduce((sum, folder) => sum + folder.files, 0) };
}

/** Dossiers de départ d'un dossier proposé, pour montrer d'où viennent ses fichiers. */
export function sourcesOf(folder: PlannedFolder): string[] {
  return [...new Set(folder.groups.flatMap((group) => group.map((file) => dirname(file.from))))];
}
