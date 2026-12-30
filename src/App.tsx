import { Loader2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import type { CleanupViewId, CoreViewId, MediaItem, ViewId } from './types';
import { buildPaletteCommands } from './app/commands';
import { useAppShortcuts } from './hooks/useAppShortcuts';
import { useDuplicateSearch } from './hooks/useDuplicateSearch';
import { useFolderDrop } from './hooks/useFolderDrop';
import { useItemActions } from './hooks/useItemActions';
import { useLibrary } from './hooks/useLibrary';
import { useMarquee } from './hooks/useMarquee';
import { useSelection } from './hooks/useSelection';
import { useTileDrag } from './hooks/useTileDrag';
import { useTheme } from './hooks/useTheme';
import { refreshAnalysis, useThumbnailPreparation } from './hooks/useThumbnailPreparation';
import { useViewData } from './hooks/useViewData';
import { CLEANUP_LABELS, type CleanupId } from './lib/cleanup';
import { fromFileList } from './lib/files';
import { hasFilters, NO_FILTERS, type QuickFilters } from './lib/filters';
import { orderedRoots, withAnalysis } from './lib/folderRules';
import { formatBytes, formatCount } from './lib/format';
import { moveTo } from './lib/importQueue';
import { pathOfDir } from './lib/linkedFolders';
import { isExcluded } from './lib/paths';
import { clampTileSize, loadSettings, NAV_LABELS } from './lib/settings';
import { onStorageError, takeStartupNotices, usePersistentState } from './lib/storage';
import { forgetAnalysed, isDesktopApp, pauseAnalysis, pickFolders, revealInFinder } from './platform/desktop';
import { ActivityPanel } from './components/activity/ActivityPanel';
import { CleanupView } from './components/cleanup/CleanupView';
import { UnreadableView } from './components/cleanup/UnreadableView';
import { CommandPalette, type Command } from './components/CommandPalette';
import { DragGhost } from './components/DragGhost';
import { DropOverlay } from './components/EmptyStates';
import { ViewerFallback, ViewFallback } from './components/Fallbacks';
import { ExploreView } from './components/ExploreView';
import FoldersView from './components/FoldersView';
import { GalleryPage } from './components/GalleryPage';
import { ItemContextMenu, type ContextTarget } from './components/ItemContextMenu';
import SelectionBar from './components/SelectionBar';
import SettingsView from './components/SettingsView';
import { ShortcutsHelp } from './components/ShortcutsHelp';
import Sidebar from './components/Sidebar';
import { MOD, StatusBar } from './components/StatusBar';
import TopBar, { FolderPicker, SEARCH_INPUT_ID } from './components/TopBar';
import { useDialogs } from './components/ui/Dialog';
import { useToast } from './components/ui/Toaster';
import Viewer from './components/viewer/Viewer';

const PlacesView = lazy(() => import('./components/PlacesView'));
const PlaceDialog = lazy(() => import('./components/PlaceDialog'));
const DuplicatesView = lazy(() => import('./components/DuplicatesView'));

export default function App() {
  const notify = useToast();
  const dialogs = useDialogs();
  const library = useLibrary(notify);
  const [settings, setSettings] = usePersistentState('settings', loadSettings);
  useTheme(settings.theme);

  // Données de la bibliothèque : messages du démarrage (reprise d'une sauvegarde…) et erreurs d'enregistrement.
  useEffect(() => {
    for (const notice of takeStartupNotices()) notify(notice);
    let lastError = { message: '', at: 0 };
    return onStorageError((message) => {
      const now = Date.now();
      if (message === lastError.message && now - lastError.at < 60_000) return;
      lastError = { message, at: now };
      notify({ tone: 'error', title: 'Changements non enregistrés', description: message, persistent: true });
    });
  }, [notify]);

  const [requestedView, setViewState] = useState<ViewId>('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [filters, setFilters] = useState<QuickFilters>(NO_FILTERS);
  const [menuOpen, setMenuOpen] = useState(false);
  const [contextTarget, setContextTarget] = useState<ContextTarget | null>(null);
  /** Éléments dont on choisit le lieu (fenêtre « Lieu de… »). */
  const [placeTarget, setPlaceTarget] = useState<string[] | null>(null);
  /** Palette ouverte : ses commandes, préparées à l'ouverture. */
  const [palette, setPalette] = useState<Command[] | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** Panneau Activité : travaux en cours, courbes, file d'attente. */
  const [activityOpen, setActivityOpen] = useState(false);
  const showActivity = useCallback(() => setActivityOpen(true), []);
  const closeActivity = useCallback(() => setActivityOpen(false), []);
  const [viewer, setViewer] = useState<{ ids: string[]; index: number; inTrash: boolean } | null>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const galleryAreaRef = useRef<HTMLDivElement>(null);

  const data = useViewData(library, requestedView, filters, deferredQuery, settings.sort, settings.blur);
  const { view, currentAlbum, collection, active, trashed, sorted, itemsById, isGalleryView, isPlaces, hasLibrary, shownQuery } = data;
  const { favorites, albums, hidden, folderRules, setFolderRules, folders } = library;
  const duplicateSearch = useDuplicateSearch(active, folderRules.ignored);
  const selector = useSelection(sorted);
  const { selection, setSelection, selectionRef, selectedIds, toggleSelect, clearSelection, leaveSelectionIfAll } = selector;

  const setView = useCallback(
    (next: ViewId) => {
      setViewState(next);
      setSelection(null);
      setFilters(NO_FILTERS);
      window.scrollTo({ top: 0 });
    },
    [setSelection],
  );
  const navigate = (next: ViewId) => {
    setView(next);
    setQuery('');
  };

  const { importFolders, importSources, refreshFolders, undo } = library;
  const openFolderPicker = useCallback(() => {
    if (!isDesktopApp) {
      folderInputRef.current?.click();
      return;
    }
    pickFolders()
      .then((paths) => importFolders(paths))
      .catch(() => notify({ tone: 'error', title: 'La fenêtre de choix du dossier n’a pas pu s’ouvrir' }));
  }, [importFolders, notify]);

  const dragging = useFolderDrop({ importFolders, importSources, notify });
  // Vignettes et analyse des photos faites à l'avance (application Mac, sur secteur) : la vue affichée d'abord.
  useThumbnailPreparation(active, isGalleryView || isPlaces ? sorted : active, library.importStatus !== null, {
    enabled: settings.analysis,
    options: settings.analysisOptions,
    unanalysed: folderRules.unanalysed,
    order: folderRules.analysisOrder,
  });
  const actions = useItemActions({ library, itemsById, currentAlbum, trashed, notify, dialogs, clearSelection, leaveSelectionIfAll, setView });

  // ---------------------------------------------------------------------------
  // Dossiers de l'analyse
  // ---------------------------------------------------------------------------

  /** Dossier que l'analyse ne doit plus regarder : ce qu'elle en savait est effacé avant tout. */
  const setAnalysed = useCallback(
    async (dir: string, analysed: boolean) => {
      const path = analysed ? null : pathOfDir(dir, folders);
      if (path) {
        try {
          // Elle repart avec la liste suivante, envoyée quand la règle change.
          await pauseAnalysis();
          await forgetAnalysed([path]);
        } catch {
          notify({ tone: 'error', title: 'L’analyse de ce dossier n’a pas pu être effacée', description: 'Réessayez dans un instant.' });
          return;
        }
        refreshAnalysis();
      }
      setFolderRules((rules) => withAnalysis(rules, dir, analysed));
    },
    [folders, notify, setFolderRules],
  );

  const analysisFolders = useMemo(() => {
    if (!activityOpen) return [];
    const counts = new Map<string, number>();
    for (const item of active) if (!isExcluded(item.id, folderRules.unanalysed)) counts.set(item.root, (counts.get(item.root) ?? 0) + 1);
    return orderedRoots([...counts.keys()].sort((a, b) => a.localeCompare(b, 'fr')), folderRules.analysisOrder).map((root) => ({ root, count: counts.get(root)! }));
  }, [activityOpen, active, folderRules]);

  const skipAnalysis = async (root: string) => {
    const confirmed = await dialogs.confirm({
      title: `Ne plus analyser « ${root} » ?`,
      message: 'Ce que l’analyse sait déjà de ses photos est effacé. Elles restent dans la galerie, et vous pourrez rallumer ce dossier dans les Réglages.',
      confirmLabel: 'Ne plus analyser',
    });
    if (confirmed) await setAnalysed(root, false);
  };

  // ---------------------------------------------------------------------------
  // Visionneuse
  // ---------------------------------------------------------------------------

  const openViewer = useCallback(
    (list: MediaItem[], item: MediaItem) => {
      const index = list.findIndex((entry) => entry.id === item.id);
      if (index !== -1) setViewer({ ids: list.map((entry) => entry.id), index, inTrash: view === 'trash' });
    },
    [view],
  );
  // Stable d'un rendu à l'autre : les vignettes affichées ne se redessinent pas à chaque progression d'import.
  const openFromGallery = useCallback((item: MediaItem) => openViewer(sorted, item), [openViewer, sorted]);

  const viewerItems = useMemo(
    () => (viewer ? viewer.ids.map((id) => itemsById.get(id)).filter((item): item is MediaItem => item !== undefined && !hidden.has(item.id)) : []),
    [viewer, itemsById, hidden],
  );

  /** Retire un élément de la visionneuse (mis à la corbeille ou restauré) et passe au suivant. */
  const dropFromViewer = useCallback((id: string) => {
    setViewer((current) => {
      if (!current) return current;
      const ids = current.ids.filter((entry) => entry !== id);
      if (ids.length === 0) return null;
      return { ...current, ids, index: Math.min(current.index, ids.length - 1) };
    });
  }, []);

  // ---------------------------------------------------------------------------
  // Clic droit, glisser vers la barre latérale, rectangle
  // ---------------------------------------------------------------------------

  /** Clic droit : sur un élément de la sélection, le menu agit sur toute la sélection. */
  const openContextMenu = useCallback(
    (item: MediaItem, point: { x: number; y: number }) => {
      const current = selectionRef.current;
      const ids = current && current.has(item.id) && current.size > 1 ? Array.from(current) : [item.id];
      setContextTarget({ ...point, item, ids });
    },
    [selectionRef],
  );

  const { drag, begin: beginDrag } = useTileDrag((ids, target) => {
    if (target.kind === 'album') actions.addIdsToAlbum(target.albumId, ids);
    else if (target.kind === 'new-album') void actions.createAlbum(ids);
    else if (target.kind === 'trash') actions.trashIds(ids);
    else actions.addIdsToFavorites(ids);
  });

  /** Glisser une vignette de la sélection emporte toute la sélection. */
  const beginTileDrag = useCallback(
    (item: MediaItem, event: PointerEvent) => {
      const current = selectionRef.current;
      beginDrag(item, current && current.has(item.id) ? Array.from(current) : [item.id], event);
    },
    [beginDrag, selectionRef],
  );

  const marquee = useMarquee(galleryAreaRef, hasLibrary && isGalleryView ? selector.onMarquee : undefined);

  // ---------------------------------------------------------------------------
  // Raccourcis, annulation, palette
  // ---------------------------------------------------------------------------

  // Taille des vignettes : curseur, ⌘+ et ⌘−, pincement du pavé tactile, menu Présentation.
  const resizeTiles = useCallback((delta: number) => setSettings((current) => ({ ...current, tileSize: clampTileSize(current.tileSize + delta) })), [setSettings]);

  const runUndo = useCallback(() => {
    const label = undo();
    notify(label ? { tone: 'info', title: 'Annulé', description: label } : { tone: 'info', title: 'Rien à annuler' });
  }, [undo, notify]);

  // Lieu affiché en grand à la place de la carte : ⌘A et la taille des vignettes portent sur ses photos.
  const [placeItems, setPlaceItems] = useState<MediaItem[] | null>(null);
  const selectable = placeItems ?? sorted;
  const inGrid = isGalleryView || placeItems !== null || view === 'cleanup:unreadable';

  const openPalette = () =>
    setPalette(
      buildPaletteCommands({
        albums,
        undoLabel: library.undoLabel,
        desktop: isDesktopApp,
        hasFolders: library.folders.length > 0,
        hasLibrary,
        isGalleryView,
        isPlaces,
        shownCount: sorted.length,
        filtersActive: hasFilters(filters),
        sort: settings.sort,
        theme: settings.theme,
        go: navigate,
        undo: runUndo,
        addFolder: openFolderPicker,
        refreshFolders,
        focusSearch: () => requestAnimationFrame(() => document.getElementById(SEARCH_INPUT_ID)?.focus()),
        selectAll: () => selector.selectAll(selectable),
        exportView: () => void actions.exportInformation(sorted.map((item) => item.id)),
        createAlbum: () => void actions.createAlbum(),
        clearFilters: () => setFilters(NO_FILTERS),
        setSort: (sort) => setSettings((current) => ({ ...current, sort })),
        resizeTiles,
        setTheme: (theme) => setSettings((current) => ({ ...current, theme })),
        showShortcuts: () => setShortcutsOpen(true),
        showActivity,
      }),
    );

  useAppShortcuts({
    viewerOpen: viewer !== null,
    selecting: selection !== null,
    onClearSelection: clearSelection,
    onSelectAll: inGrid && selectable.length > 0 ? () => selector.selectAll(selectable) : undefined,
    onResize: resizeTiles,
    resizeByKey: inGrid && hasLibrary,
    onOpenPalette: openPalette,
    onShowShortcuts: () => setShortcutsOpen(true),
    onUndo: runUndo,
    onAddFolder: openFolderPicker,
    onRefreshFolders: refreshFolders,
  });

  // ---------------------------------------------------------------------------
  // Rendu
  // ---------------------------------------------------------------------------

  const { cleanupId, cleanupGallery } = data;
  const openCleanup = () => navigate('cleanup');
  const title = currentAlbum ? currentAlbum.name : collection ? collection.name : cleanupId ? CLEANUP_LABELS[cleanupId as CleanupId].title : view === 'settings' ? 'Réglages' : NAV_LABELS[view as CoreViewId];
  const allSelectedFavorites = selectedIds.length > 0 && selectedIds.every((id) => favorites.has(id));

  // Barre d'état : ce qui est affiché, ou ce qui est sélectionné.
  const status = useMemo(() => {
    if (selection && selection.size > 0) {
      const size = selectedIds.reduce((sum, id) => sum + (itemsById.get(id)?.size ?? 0), 0);
      return `${formatCount(selection.size, 'élément sélectionné', 'éléments sélectionnés')} sur ${sorted.length.toLocaleString('fr-FR')}, ${formatBytes(size)}`;
    }
    const size = formatBytes(sorted.reduce((sum, item) => sum + item.size, 0));
    if (shownQuery) return `${formatCount(sorted.length, 'résultat')} pour « ${shownQuery} », ${size}`;
    if (hasFilters(filters)) return `${sorted.length.toLocaleString('fr-FR')} sur ${formatCount(data.viewItems.length, 'élément')} avec les filtres, ${size}`;
    const videos = sorted.filter((item) => item.kind === 'video').length;
    const photos = sorted.length - videos;
    const detail = photos > 0 && videos > 0 ? ` : ${formatCount(photos, 'photo')} et ${formatCount(videos, 'vidéo')}` : '';
    return `${formatCount(sorted.length, 'élément')}${detail}, ${size}`;
  }, [selection, selectedIds, itemsById, sorted, shownQuery, filters, data.viewItems.length]);

  const renderContent = () => {
    if (view === 'settings') {
      return (
        <SettingsView
          settings={settings}
          onChange={setSettings}
          hiddenCount={hidden.size}
          onUnhideAll={library.unhideAll}
          libraryCount={library.items.length}
          onClearLibrary={actions.clearLibrary}
          analysis={{ libraryItems: data.loadedItems, unanalysed: folderRules.unanalysed, onAnalysedChange: (dir, analysed) => void setAnalysed(dir, analysed), onDetails: showActivity }}
        />
      );
    }
    if (view === 'folders') {
      return (
        <FoldersView
          items={data.loadedItems}
          excluded={library.excluded}
          onSetExcluded={library.setFolderExcluded}
          onRemoveRoot={library.removeFolder}
          onAddFolder={openFolderPicker}
          folders={library.folders}
          missing={library.missingFolders}
          onRefreshFolder={(path) => library.importFolders([path], 'refresh')}
          onRevealFolder={(path) => void revealInFinder(path)}
          onForgetFolder={library.forgetFolder}
          organizer={isDesktopApp ? library.organizer : undefined}
          reading={library.importStatus !== null}
        />
      );
    }
    if (view === 'explore' && hasLibrary) {
      return (
        <ExploreView
          collections={data.collections}
          analysis={settings.analysis}
          onResume={() => setSettings((current) => ({ ...current, analysis: true }))}
          onOpen={(id) => navigate(`collection:${id}`)}
          onDetails={showActivity}
        />
      );
    }
    if (view === 'cleanup' && hasLibrary) {
      return (
        <CleanupView
          search={duplicateSearch}
          cleanup={data.cleanup}
          unreadable={data.unreadable}
          unopened={library.unopened.length}
          keptCount={library.kept.size}
          onUnkeep={library.unkeepAll}
          onOpen={(id) => navigate(`cleanup:${id}` satisfies CleanupViewId)}
        />
      );
    }
    if (view === 'cleanup:unreadable' && hasLibrary) {
      return (
        <UnreadableView
          items={sorted}
          unopened={library.unopened}
          selection={selection}
          onToggleSelect={toggleSelect}
          onSelectAll={() => selector.selectAll(sorted)}
          onBack={openCleanup}
        />
      );
    }
    if (view === 'cleanup:duplicates' && hasLibrary) {
      return (
        <Suspense fallback={null}>
          <DuplicatesView
            search={duplicateSearch}
            libraryItems={data.loadedItems}
            rules={folderRules}
            onRulesChange={setFolderRules}
            onDetails={showActivity}
            onBack={openCleanup}
            favorites={favorites}
            albums={albums}
            places={library.manualPlaces}
            duplicates={library.duplicates}
            reading={library.importStatus !== null}
            onOpen={openViewer}
          />
        </Suspense>
      );
    }
    if (isPlaces && hasLibrary) {
      return (
        <Suspense
          fallback={
            <div className="flex h-[calc(100vh-4rem)] items-center justify-center text-muted">
              <Loader2 className="size-6 animate-spin" aria-label="Chargement de la carte" />
            </div>
          }
        >
          <PlacesView
            items={sorted}
            favorites={favorites}
            selection={selection}
            badges={settings.badges}
            mapStyle={settings.mapStyle}
            placeNames={settings.placeNames}
            layout={settings.placeLayout}
            onLayoutChange={(placeLayout) => setSettings((current) => ({ ...current, placeLayout }))}
            tileSize={settings.tileSize}
            onResize={resizeTiles}
            onFullChange={setPlaceItems}
            onOpen={openViewer}
            onToggleSelect={toggleSelect}
            onToggleGroup={selector.toggleGroup}
            onContextMenu={openContextMenu}
            onBeginDrag={beginTileDrag}
          />
        </Suspense>
      );
    }
    return (
      <GalleryPage
        areaRef={galleryAreaRef}
        hasLibrary={hasLibrary}
        importStatus={library.importStatus}
        onAddFolder={openFolderPicker}
        view={view}
        currentAlbum={currentAlbum}
        collection={collection}
        cleanup={cleanupGallery}
        blur={settings.blur}
        onBlurChange={(blur) => setSettings((current) => ({ ...current, blur }))}
        onCleanup={openCleanup}
        viewItems={data.viewItems}
        filtered={data.filtered}
        sorted={sorted}
        groups={data.groups}
        trashedCount={trashed.length}
        filters={filters}
        filterCounts={data.filterCounts}
        onFiltersChange={setFilters}
        query={shownQuery}
        sort={settings.sort}
        tileSize={settings.tileSize}
        badges={settings.badges}
        favorites={favorites}
        selection={selection}
        onOpen={openFromGallery}
        onToggleSelect={toggleSelect}
        onToggleGroup={selector.toggleGroup}
        onResize={resizeTiles}
        onContextMenu={openContextMenu}
        onBeginDrag={beginTileDrag}
        onEmptyTrash={() => void actions.emptyTrash()}
        onRenameAlbum={() => void actions.renameAlbum()}
        onDeleteAlbum={() => void actions.deleteAlbum()}
        onExplore={() => navigate('explore')}
      />
    );
  };

  return (
    <div className="flex min-h-screen">
      <Sidebar
        view={view}
        nav={settings.nav}
        counts={data.counts}
        albums={albums}
        albumCounts={data.albumCounts}
        library={data.librarySummary}
        open={menuOpen}
        onNavigate={navigate}
        onCreateAlbum={() => void actions.createAlbum()}
        onClose={() => setMenuOpen(false)}
        onDetails={showActivity}
        dragActive={drag !== null}
        dropOver={drag?.over ?? null}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b select-none border-line bg-paper/92 backdrop-blur-md">
          {selection ? (
            <SelectionBar
              count={selection.size}
              total={selectable.length}
              inTrash={view === 'trash'}
              currentAlbum={currentAlbum}
              albums={albums}
              allFavorites={allSelectedFavorites}
              onClear={clearSelection}
              onSelectAll={() => selector.selectAll(selectable)}
              onFavorite={(value) => library.setFavorite(selectedIds, value)}
              onAddToAlbum={(id) => actions.addIdsToAlbum(id, selectedIds)}
              onAddToNewAlbum={() => void actions.createAlbum(selectedIds)}
              onRemoveFromAlbum={() => actions.removeIdsFromAlbum(selectedIds)}
              onDownload={() => void actions.downloadIds(selectedIds)}
              onExport={() => void actions.exportInformation(selectedIds)}
              onTrash={() => actions.trashIds(selectedIds)}
              onKeep={
                cleanupGallery
                  ? () => {
                      library.keepItems(selectedIds);
                      clearSelection();
                    }
                  : undefined
              }
              onRestore={() => actions.restoreIds(selectedIds)}
              onDeletePermanently={() => void actions.deletePermanently(selectedIds)}
            />
          ) : (
            <TopBar
              title={title}
              query={query}
              onQueryChange={setQuery}
              showSearch={hasLibrary && (isGalleryView || isPlaces)}
              sort={settings.sort}
              onSortChange={(sort) => setSettings((current) => ({ ...current, sort }))}
              showSort={hasLibrary && isGalleryView && !cleanupGallery}
              canSelect={hasLibrary && (isGalleryView || isPlaces) && sorted.length > 0}
              onStartSelection={() => setSelection(new Set())}
              onAddFolder={openFolderPicker}
              onOpenMenu={() => setMenuOpen(true)}
              importStatus={library.importStatus}
              onCancelImport={library.cancelImport}
              copyStatus={actions.copyStatus}
              onCancelCopy={actions.cancelCopy}
              onDetails={showActivity}
            />
          )}
        </header>

        <main className="min-w-0 flex-1">
          <ErrorBoundary FallbackComponent={ViewFallback} resetKeys={[view]}>
            {renderContent()}
          </ErrorBoundary>
        </main>

        {hasLibrary && isGalleryView && (
          <StatusBar onOpenPalette={openPalette} onOpenShortcuts={() => setShortcutsOpen(true)}>
            {status}
          </StatusBar>
        )}
      </div>

      {!isDesktopApp && <FolderPicker inputRef={folderInputRef} onFiles={(files) => library.importSources(fromFileList(files))} />}

      {viewer && viewerItems.length > 0 && (
        <ErrorBoundary FallbackComponent={ViewerFallback} onReset={() => setViewer(null)}>
          <Viewer
            items={viewerItems}
            index={Math.min(viewer.index, viewerItems.length - 1)}
            onIndexChange={(index) => setViewer((current) => (current ? { ...current, index } : current))}
            onClose={() => setViewer(null)}
            favorites={favorites}
            onToggleFavorite={library.toggleFavorite}
            inTrash={viewer.inTrash}
            onTrash={(item) => {
              library.moveToTrash([item.id]);
              dropFromViewer(item.id);
            }}
            onRestore={(item) => {
              library.restore([item.id]);
              notify({ tone: 'success', title: 'Élément restauré' });
              dropFromViewer(item.id);
            }}
            badges={settings.badges}
            mapStyle={settings.mapStyle}
            placeNames={settings.placeNames}
            onCopySaved={(written, original) => void library.addWrittenFile(written, original)}
            onEditPlace={(item) => setPlaceTarget([item.id])}
            onSearch={(text) => {
              setViewer(null);
              setView('all');
              setQuery(text);
            }}
          />
        </ErrorBoundary>
      )}

      {contextTarget && (
        <ItemContextMenu
          target={contextTarget}
          selected={selection?.has(contextTarget.item.id) ?? false}
          allFavorites={contextTarget.ids.every((id) => favorites.has(id))}
          albums={albums}
          currentAlbum={currentAlbum}
          inTrash={view === 'trash'}
          onClose={() => setContextTarget(null)}
          onOpen={(item) => openViewer(sorted.some((entry) => entry.id === item.id) ? sorted : [item], item)}
          onToggleSelect={(item) => toggleSelect(item, { shiftKey: false })}
          onFavorite={(ids, value) => library.setFavorite(ids, value)}
          onAddToAlbum={actions.addIdsToAlbum}
          onAddToNewAlbum={(ids) => void actions.createAlbum(ids)}
          onRemoveFromAlbum={actions.removeIdsFromAlbum}
          onSetPlace={setPlaceTarget}
          onReveal={(item) => item.file.path && void revealInFinder(item.file.path)}
          onCopy={(ids) => void actions.downloadIds(ids)}
          onExport={(ids) => void actions.exportInformation(ids)}
          onTrash={actions.trashIds}
          onRestore={actions.restoreIds}
          onDeletePermanently={(ids) => void actions.deletePermanently(ids)}
        />
      )}

      {palette && <CommandPalette commands={palette} items={active} onOpenItem={(item) => openViewer(active, item)} onClose={() => setPalette(null)} />}
      {shortcutsOpen && <ShortcutsHelp onClose={() => setShortcutsOpen(false)} />}

      {placeTarget && (
        <Suspense fallback={null}>
          <PlaceDialog
            targets={library.items.filter((item) => placeTarget.includes(item.id))}
            items={active}
            mapStyle={settings.mapStyle}
            onSave={(place) => {
              library.setManualPlace(placeTarget, place);
              setPlaceTarget(null);
              notify({ tone: 'success', title: placeTarget.length === 1 ? 'Lieu enregistré' : `Lieu enregistré pour ${formatCount(placeTarget.length, 'élément')}`, description: `${MOD} Z pour annuler.` });
            }}
            onRemove={
              library.items.some((item) => item.manualPlace && placeTarget.includes(item.id))
                ? () => {
                    library.setManualPlace(placeTarget, null);
                    setPlaceTarget(null);
                    notify({ tone: 'info', title: 'Lieu ajouté retiré', description: `${MOD} Z pour annuler.` });
                  }
                : undefined
            }
            onClose={() => setPlaceTarget(null)}
          />
        </Suspense>
      )}

      {activityOpen && (
        <ActivityPanel
          waiting={library.queue.waiting}
          onMove={library.moveInQueue}
          onRemove={library.removeFromQueue}
          analysisFolders={analysisFolders}
          onMoveAnalysis={(root, index) =>
            setFolderRules((rules) => ({
              ...rules,
              analysisOrder: moveTo(
                analysisFolders.map((folder) => ({ id: folder.root })),
                root,
                index,
              ).map(({ id }) => id),
            }))
          }
          onSkipAnalysis={(root) => void skipAnalysis(root)}
          onPauseAnalysis={() => {
            setSettings((current) => ({ ...current, analysis: false }));
            pauseAnalysis().catch(() => undefined);
          }}
          onClose={closeActivity}
        />
      )}

      {drag && <DragGhost drag={drag} albums={albums} />}
      {marquee && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-[60] rounded-sm border border-accent bg-accent/10"
          style={{ left: marquee.left, top: marquee.top, width: marquee.width, height: marquee.height }}
        />
      )}

      {dragging && <DropOverlay />}
    </div>
  );
}
