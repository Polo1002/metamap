export interface Album {
  id: string;
  name: string;
  mediaIds: Set<string>;
}

export interface LoadedFolder {
  id: string; // Used to identify root directory
  name: string; // Same as id in our case (the webkit relative path root)
  fileCount: number;
  addedAt: Date;
  size: number;
}

export type TabSection = 'main' | 'collections' | 'bottom';

export interface TabConfig {
  id: string;
  label: string;
  iconName: string;
  section: TabSection;
  visible: boolean;
  locked: boolean;
}

export const DEFAULT_TAB_CONFIG: TabConfig[] = [
  { id: 'all', label: 'Photos & Vidéos', iconName: 'image', section: 'main', visible: true, locked: true },
  { id: 'folders', label: 'Dossiers', iconName: 'folder', section: 'main', visible: true, locked: false },
  { id: 'recent', label: 'Récemment ajoutées', iconName: 'clock', section: 'collections', visible: true, locked: false },
  { id: 'favorites', label: 'Favoris', iconName: 'star', section: 'collections', visible: true, locked: false },
  { id: 'screenshots', label: "Captures d'écran", iconName: 'monitor', section: 'collections', visible: true, locked: false },
  { id: 'places', label: 'Lieux', iconName: 'map', section: 'collections', visible: true, locked: false },
  { id: 'photos', label: 'Photos', iconName: 'image', section: 'collections', visible: true, locked: false },
  { id: 'videos', label: 'Vidéos', iconName: 'film', section: 'collections', visible: true, locked: false },
  { id: 'trash', label: 'Corbeille', iconName: 'trash2', section: 'bottom', visible: true, locked: false },
];
