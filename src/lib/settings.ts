import type { AnalysisOptions, AnalysisPace, CoreViewId, MapStyle, NavItemConfig, NavSection, PlaceLayout, Settings, SortOption, ThemeMode } from '../types';
import { isDesktopApp } from '../platform/desktop';
import { BLUR_LIMITS, type BlurLevel } from './cleanup';
import { NAV_SECTIONS } from './navOrder';
import { readStored } from './storage';

export const NAV_LABELS: Record<CoreViewId, string> = {
  all: 'Photos et vidéos',
  explore: 'Explorer',
  folders: 'Dossiers',
  recent: '30 derniers jours',
  favorites: 'Favoris',
  screenshots: "Captures d'écran",
  places: 'Lieux',
  photos: 'Photos',
  videos: 'Vidéos',
  cleanup: 'Ménage',
  trash: 'Corbeille',
};

/** Onglets toujours visibles, qu'on ne peut pas masquer. */
export const LOCKED_VIEWS: ReadonlySet<CoreViewId> = new Set(['all']);

const ALL_NAV: NavItemConfig[] = [
  { id: 'all', section: 'main', visible: true },
  { id: 'explore', section: 'main', visible: true },
  { id: 'places', section: 'main', visible: true },
  { id: 'folders', section: 'main', visible: true },
  { id: 'favorites', section: 'collections', visible: true },
  { id: 'recent', section: 'collections', visible: true },
  { id: 'photos', section: 'collections', visible: true },
  { id: 'videos', section: 'collections', visible: true },
  { id: 'screenshots', section: 'collections', visible: true },
  { id: 'cleanup', section: 'bottom', visible: true },
  { id: 'trash', section: 'bottom', visible: true },
];

/** La version web n'analyse pas les photos : elle n'a pas l'onglet Explorer. */
export const DEFAULT_NAV = ALL_NAV.filter((item) => isDesktopApp || item.id !== 'explore');

export const NAV_SECTION_LABELS: Record<NavSection, string> = {
  main: 'Bibliothèque',
  collections: 'Collections',
  bottom: 'Autres',
};

export const SORT_LABELS: Record<SortOption, string> = {
  'date-desc': 'Plus récentes',
  'date-asc': 'Plus anciennes',
  'name-asc': 'Nom (A → Z)',
  'name-desc': 'Nom (Z → A)',
  'size-desc': 'Plus lourdes',
  'size-asc': 'Plus légères',
  camera: 'Appareil',
  location: 'Lieu (nord → sud)',
  type: 'Format de fichier',
};

/** Hauteur des rangées de la galerie (px), de la plus petite à la plus grande vignette. */
export const TILE_SIZES = [104, 144, 190, 244, 316] as const;
const DEFAULT_TILE_SIZE = 2;

const DEFAULT_ANALYSIS: AnalysisOptions = { text: true, videos: true, onBattery: false, pace: 'normal' };

export const DEFAULT_SETTINGS: Settings = {
  theme: 'auto',
  mapStyle: 'fr',
  placeLayout: 'side',
  placeNames: true,
  badges: { quality: true, location: true, metadata: true, always: false },
  sort: 'date-desc',
  nav: DEFAULT_NAV,
  tileSize: DEFAULT_TILE_SIZE,
  analysis: true,
  analysisOptions: DEFAULT_ANALYSIS,
  blur: 'medium',
};

/** Indice de taille borné à TILE_SIZES. */
export const clampTileSize = (index: number) => Math.min(Math.max(Math.round(index), 0), TILE_SIZES.length - 1);

const THEMES: ThemeMode[] = ['auto', 'light', 'dark'];
const MAP_STYLES: MapStyle[] = ['fr', 'osm'];
const PLACE_LAYOUTS: PlaceLayout[] = ['side', 'full'];
const PACES: AnalysisPace[] = ['discreet', 'normal', 'fast'];
const VIEW_IDS = new Set<string>(DEFAULT_NAV.map((item) => item.id));

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const pick = <T,>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);

/**
 * Ordre et visibilité des onglets, complétés avec les valeurs par défaut :
 * un onglet ajouté dans une nouvelle version apparaît même si la configuration est ancienne.
 */
export function normalizeNav(value: unknown): NavItemConfig[] {
  if (!Array.isArray(value)) return DEFAULT_NAV;
  const seen = new Set<string>();
  const result: NavItemConfig[] = [];
  for (const entry of value) {
    if (!isObject(entry) || typeof entry.id !== 'string') continue;
    // L'onglet Doublons fait maintenant partie de Ménage, à la même place.
    const id = (entry.id === 'duplicates' ? 'cleanup' : entry.id) as CoreViewId;
    if (!VIEW_IDS.has(id) || seen.has(id)) continue;
    const fallback = DEFAULT_NAV.find((item) => item.id === id)!;
    seen.add(id);
    result.push({
      id,
      section: pick(entry.section, NAV_SECTIONS, fallback.section),
      visible: LOCKED_VIEWS.has(id) ? true : bool(entry.visible, true),
    });
  }
  // Juste après l'onglet qui le précède d'habitude.
  DEFAULT_NAV.forEach((item, index) => {
    if (seen.has(item.id)) return;
    const before = result.findIndex((entry) => entry.id === DEFAULT_NAV[index - 1]?.id);
    result.splice(before === -1 ? result.length : before + 1, 0, item);
  });
  return result;
}

export function normalizeSettings(value: unknown): Settings {
  if (!isObject(value)) return DEFAULT_SETTINGS;
  const badges = isObject(value.badges) ? value.badges : {};
  const analysis = isObject(value.analysisOptions) ? value.analysisOptions : {};
  return {
    theme: pick(value.theme, THEMES, DEFAULT_SETTINGS.theme),
    mapStyle: pick(value.mapStyle, MAP_STYLES, DEFAULT_SETTINGS.mapStyle),
    placeLayout: pick(value.placeLayout, PLACE_LAYOUTS, DEFAULT_SETTINGS.placeLayout),
    placeNames: bool(value.placeNames, DEFAULT_SETTINGS.placeNames),
    badges: {
      quality: bool(badges.quality, true),
      location: bool(badges.location, true),
      metadata: bool(badges.metadata, true),
      always: bool(badges.always, false),
    },
    sort: pick(value.sort, Object.keys(SORT_LABELS) as SortOption[], DEFAULT_SETTINGS.sort),
    nav: normalizeNav(value.nav),
    tileSize: typeof value.tileSize === 'number' && Number.isFinite(value.tileSize) ? clampTileSize(value.tileSize) : DEFAULT_TILE_SIZE,
    analysis: bool(value.analysis, DEFAULT_SETTINGS.analysis),
    analysisOptions: {
      text: bool(analysis.text, DEFAULT_ANALYSIS.text),
      videos: bool(analysis.videos, DEFAULT_ANALYSIS.videos),
      onBattery: bool(analysis.onBattery, DEFAULT_ANALYSIS.onBattery),
      pace: pick(analysis.pace, PACES, DEFAULT_ANALYSIS.pace),
    },
    blur: pick(value.blur, Object.keys(BLUR_LIMITS) as BlurLevel[], DEFAULT_SETTINGS.blur),
  };
}

/** Charge les réglages, en reprenant ceux de la première version de MetaMap s'il en existe. */
export function loadSettings(): Settings {
  const stored = readStored<unknown>('settings', null);
  if (stored) return normalizeSettings(stored);

  const legacy = {
    theme: readStored<unknown>('theme', undefined),
    mapStyle: readStored<unknown>('mapLanguage', undefined) === 'en' ? 'osm' : 'fr',
    badges: {
      quality: readStored<unknown>('showQualityBadges', undefined),
      location: readStored<unknown>('showLocationMissingBadge', undefined),
      metadata: readStored<unknown>('showMetaMissingBadge', undefined),
    },
    nav: readStored<unknown>('tabConfig', undefined),
  };
  return normalizeSettings(legacy);
}
