import type { BlurLevel } from './lib/cleanup';
import type { MediaFile } from './lib/mediaFile';

export type MediaKind = 'image' | 'video';

/** Un fichier choisi par l'utilisateur, avec son chemin relatif complet (dossier racine compris). */
export interface SourceFile {
  file: MediaFile;
  path: string;
}

export interface MediaItem {
  /** Chemin relatif normalisé, par exemple « Photos/2023/IMG_0001.HEIC ». Sert d'identifiant stable. */
  id: string;
  /** Dossier racine chargé, par exemple « Photos ». */
  root: string;
  /** Dossier parent, par exemple « Photos/2023 ». */
  dir: string;
  file: MediaFile;
  name: string;
  /** Extension en minuscules, sans le point. */
  ext: string;
  kind: MediaKind;
  /** Date de prise de vue si elle est connue, sinon date de modification du fichier. */
  date: Date;
  hasCaptureDate: boolean;
  size: number;
  lastModified: number;
  /** Dimensions telles qu'affichées (rotation EXIF appliquée). 0 si inconnues. */
  width: number;
  height: number;
  make?: string;
  model?: string;
  lens?: string;
  /** Réglages de prise de vue lisibles, par exemple ["f/1,8", "1/120 s", "ISO 50"]. */
  settings: string[];
  duration?: number;
  fps?: number;
  codec?: string;
  lat?: number;
  lon?: number;
  /** Lieu ajouté à la main dans MetaMap (le fichier n'est pas modifié). */
  manualPlace?: boolean;
  description?: string;
  metadataCount: number;
}

export interface Album {
  id: string;
  name: string;
  mediaIds: string[];
  createdAt?: number;
}

export type CoreViewId =
  | 'all'
  /** Collections automatiques (application Mac). */
  | 'explore'
  | 'folders'
  | 'recent'
  | 'favorites'
  | 'screenshots'
  | 'places'
  | 'photos'
  | 'videos'
  /** Ménage : doublons, photos floues, fichiers illisibles… */
  | 'cleanup'
  | 'trash';

export type AlbumViewId = `album:${string}`;
/** Une collection automatique (lib/collections.ts). */
export type CollectionViewId = `collection:${string}`;
/** Une sorte de fichiers à trier dans l'onglet Ménage (lib/cleanup.ts). */
export type CleanupViewId = `cleanup:${string}`;
export type ViewId = CoreViewId | 'settings' | AlbumViewId | CollectionViewId | CleanupViewId;

export type NavSection = 'main' | 'collections' | 'bottom';

export interface NavItemConfig {
  id: CoreViewId;
  section: NavSection;
  visible: boolean;
}

export type ThemeMode = 'auto' | 'light' | 'dark';
export type MapStyle = 'fr' | 'osm';
/** Photos d'un lieu ouvert sur la carte : à côté d'elle, ou en grand à sa place. */
export type PlaceLayout = 'side' | 'full';

export type SortOption =
  | 'date-desc'
  | 'date-asc'
  | 'name-asc'
  | 'name-desc'
  | 'size-desc'
  | 'size-asc'
  | 'camera'
  | 'location'
  | 'type';

export interface BadgeSettings {
  quality: boolean;
  location: boolean;
  metadata: boolean;
  /** Pictogrammes toujours visibles ; sinon seulement au survol d'une vignette. */
  always: boolean;
}

/** Rythme de l'analyse : combien de photos à la fois, et avec quelle priorité. */
export type AnalysisPace = 'discreet' | 'normal' | 'fast';

export interface AnalysisOptions {
  /** Lire le texte des photos : l'étape la plus longue. */
  text: boolean;
  videos: boolean;
  /** Continuer quand le Mac n'est pas branché. */
  onBattery: boolean;
  pace: AnalysisPace;
}

export interface Settings {
  theme: ThemeMode;
  mapStyle: MapStyle;
  placeLayout: PlaceLayout;
  placeNames: boolean;
  badges: BadgeSettings;
  sort: SortOption;
  nav: NavItemConfig[];
  /** Taille des vignettes : indice dans TILE_SIZES (lib/settings). */
  tileSize: number;
  /** Analyser les photos en arrière-plan (application Mac) ; faux : en pause. */
  analysis: boolean;
  analysisOptions: AnalysisOptions;
  /** À partir de quel flou une photo est proposée dans l'onglet Ménage. */
  blur: BlurLevel;
}

export interface FolderInfo {
  name: string;
  addedAt: number;
}

export interface ImportStatus {
  /** Premier dossier en cours de lecture. */
  folder: string;
  /** Dossiers lus en même temps, sur des disques différents. */
  folders: number;
  current: number;
  /** 0 tant que la liste des fichiers du dossier n'est pas connue. */
  total: number;
  queued: number;
  /** Temps restant estimé, en secondes ; absent tant que le rythme de lecture n'est pas connu. */
  remaining?: number;
}
