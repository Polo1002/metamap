import { ArrowDownUp, ChartSpline, CircleCheck, CopyCheck, FileSpreadsheet, FilterX, FolderOpen, FolderPlus, Keyboard, Minus, Monitor, Moon, Plus, RefreshCw, Search, Settings as SettingsIcon, Sun, Undo2 } from 'lucide-react';
import type { Album, CoreViewId, SortOption, ThemeMode, ViewId } from '../types';
import type { Command } from '../components/CommandPalette';
import { NAV_ICONS } from '../components/Sidebar';
import { MOD } from '../components/StatusBar';
import { formatCount } from '../lib/format';
import { NAV_LABELS, SORT_LABELS } from '../lib/settings';

/** Vues proposées dans « Aller à », dans l'ordre de la barre latérale par défaut. */
const PALETTE_VIEWS: CoreViewId[] = ['all', 'explore', 'places', 'folders', 'favorites', 'recent', 'photos', 'videos', 'screenshots', 'cleanup', 'trash'];

export interface CommandContext {
  albums: Album[];
  /** Dernière action qu'on peut défaire (« Mise à la corbeille de 3 éléments »). */
  undoLabel: string | null;
  desktop: boolean;
  hasFolders: boolean;
  hasLibrary: boolean;
  isGalleryView: boolean;
  isPlaces: boolean;
  /** Éléments affichés dans la vue. */
  shownCount: number;
  filtersActive: boolean;
  sort: SortOption;
  theme: ThemeMode;
  go: (view: ViewId) => void;
  undo: () => void;
  addFolder: () => void;
  refreshFolders: () => void;
  focusSearch: () => void;
  selectAll: () => void;
  exportView: () => void;
  createAlbum: () => void;
  clearFilters: () => void;
  setSort: (sort: SortOption) => void;
  resizeTiles: (delta: number) => void;
  setTheme: (theme: ThemeMode) => void;
  showShortcuts: () => void;
  showActivity: () => void;
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** Commandes de la palette (⌘K), selon ce qui est possible dans la vue en cours. */
export function buildPaletteCommands(context: CommandContext): Command[] {
  const commands: Command[] = [];
  for (const id of PALETTE_VIEWS) {
    if (id === 'explore' && !context.desktop) continue;
    const Icon = NAV_ICONS[id];
    commands.push({ id: `go:${id}`, section: 'Aller à', label: NAV_LABELS[id], icon: <Icon />, run: () => context.go(id) });
  }
  commands.push({ id: 'go:duplicates', section: 'Aller à', label: 'Doublons', keywords: 'ménage copies', icon: <CopyCheck />, run: () => context.go('cleanup:duplicates') });
  for (const album of context.albums) {
    commands.push({ id: `go:album:${album.id}`, section: 'Aller à', label: `Album « ${album.name} »`, keywords: 'album', icon: <FolderOpen />, run: () => context.go(`album:${album.id}`) });
  }
  commands.push({ id: 'go:settings', section: 'Aller à', label: 'Réglages', keywords: 'préférences options', icon: <SettingsIcon />, run: () => context.go('settings') });

  if (context.undoLabel) {
    commands.push({ id: 'undo', section: 'Actions', label: `Annuler : ${lowerFirst(context.undoLabel)}`, icon: <Undo2 />, shortcut: [MOD, 'Z'], run: context.undo });
  }
  commands.push({ id: 'add-folder', section: 'Actions', label: 'Ajouter un dossier…', keywords: 'importer ouvrir', icon: <FolderPlus />, shortcut: context.desktop ? [MOD, 'O'] : undefined, run: context.addFolder });
  if (context.desktop && context.hasFolders) {
    commands.push({ id: 'refresh', section: 'Actions', label: 'Actualiser les dossiers', icon: <RefreshCw />, shortcut: [MOD, 'R'], run: context.refreshFolders });
  }
  if (context.hasLibrary && (context.isGalleryView || context.isPlaces)) {
    commands.push({ id: 'search', section: 'Actions', label: 'Rechercher', icon: <Search />, shortcut: ['/'], run: context.focusSearch });
  }
  if (context.hasLibrary && context.isGalleryView && context.shownCount > 0) {
    commands.push({ id: 'select-all', section: 'Actions', label: 'Tout sélectionner', icon: <CircleCheck />, shortcut: [MOD, 'A'], run: context.selectAll });
    commands.push({
      id: 'export-view',
      section: 'Actions',
      label: `Exporter les informations de cette vue (${formatCount(context.shownCount, 'élément')})…`,
      keywords: 'csv tableur excel numbers',
      icon: <FileSpreadsheet />,
      run: context.exportView,
    });
  }
  commands.push({ id: 'activity', section: 'Actions', label: 'Afficher l’activité', keywords: 'avancement progression analyse file attente vitesse courbe', icon: <ChartSpline />, run: context.showActivity });
  commands.push({ id: 'new-album', section: 'Actions', label: 'Nouvel album…', icon: <Plus />, run: context.createAlbum });
  if (context.filtersActive) commands.push({ id: 'clear-filters', section: 'Actions', label: 'Effacer les filtres', icon: <FilterX />, run: context.clearFilters });

  if (context.hasLibrary && context.isGalleryView) {
    for (const sort of Object.keys(SORT_LABELS) as SortOption[]) {
      if (sort === context.sort) continue;
      commands.push({ id: `sort:${sort}`, section: 'Affichage', label: `Trier : ${SORT_LABELS[sort]}`, keywords: 'tri ordre', icon: <ArrowDownUp />, run: () => context.setSort(sort) });
    }
    commands.push({ id: 'tiles-larger', section: 'Affichage', label: 'Agrandir les vignettes', keywords: 'taille zoom', icon: <Plus />, shortcut: [MOD, '+'], run: () => context.resizeTiles(1) });
    commands.push({ id: 'tiles-smaller', section: 'Affichage', label: 'Réduire les vignettes', keywords: 'taille zoom', icon: <Minus />, shortcut: [MOD, '−'], run: () => context.resizeTiles(-1) });
  }
  const themes: Array<[ThemeMode, string, Command['icon']]> = [
    ['light', 'Thème clair', <Sun key="sun" />],
    ['dark', 'Thème sombre', <Moon key="moon" />],
    ['auto', 'Thème automatique (comme le système)', <Monitor key="monitor" />],
  ];
  for (const [theme, label, icon] of themes) {
    if (theme !== context.theme) commands.push({ id: `theme:${theme}`, section: 'Affichage', label, keywords: 'apparence couleur nuit jour', icon, run: () => context.setTheme(theme) });
  }
  commands.push({ id: 'shortcuts', section: 'Aide', label: 'Raccourcis clavier', keywords: 'aide clavier touches', icon: <Keyboard />, shortcut: ['?'], run: context.showShortcuts });
  return commands;
}
