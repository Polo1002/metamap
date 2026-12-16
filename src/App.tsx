import { FolderOpen, Images, Loader2, MoreHorizontal, Pencil, SearchX, Trash2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import type { CoreViewId, MediaItem, ViewId } from './types';
import { useLibrary } from './hooks/useLibrary';
import { useTheme } from './hooks/useTheme';
import { fromDataTransfer, fromFileList } from './lib/files';
import { formatBytes, formatCount } from './lib/format';
import { filterByView, groupItems, searchItems, sortItems } from './lib/library';
import { isExcluded } from './lib/paths';
import { loadSettings, NAV_LABELS } from './lib/settings';
import { usePersistentState } from './lib/storage';
import { downloadFiles } from './lib/utils';
import { DropOverlay, EmptyView, Welcome } from './components/EmptyStates';
import FoldersView from './components/FoldersView';
import Gallery, { type SelectGesture } from './components/Gallery';
import SelectionBar from './components/SelectionBar';
import SettingsView from './components/SettingsView';
import Sidebar from './components/Sidebar';
import TopBar, { FolderPicker } from './components/TopBar';
import { Button } from './components/ui/Button';
import { useDialogs } from './components/ui/Dialog';
import { Menu, MenuItem } from './components/ui/Menu';
import { useToast } from './components/ui/Toaster';
import Viewer from './components/viewer/Viewer';

const PlacesView = lazy(() => import('./components/PlacesView'));

const GALLERY_VIEWS = new Set<CoreViewId>(['all', 'recent', 'favorites', 'screenshots', 'photos', 'videos', 'trash']);
const MAX_DOWNLOADS = 50;

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (/INPUT|TEXTAREA|SELECT/.test(target.tagName) || target.isContentEditable);

const EMPTY_MESSAGES: Partial<Record<CoreViewId, { title: string; text: string }>> = {
  all: { title: 'Aucun élément affiché', text: 'Tous les dossiers sont masqués. Réaffichez-les depuis la page Dossiers.' },
  favorites: { title: 'Aucun favori', text: 'Ouvrez une photo et touchez l’étoile, ou appuyez sur F, pour la retrouver ici.' },
  recent: { title: 'Rien ces 30 derniers jours', text: 'Les photos et vidéos prises au cours du dernier mois apparaissent ici.' },
  screenshots: { title: 'Aucune capture d’écran', text: 'Les fichiers dont le nom contient « Screenshot » ou « Capture d’écran » apparaissent ici.' },
  photos: { title: 'Aucune photo', text: 'Les dossiers chargés ne contiennent que des vidéos.' },
  videos: { title: 'Aucune vidéo', text: 'Les dossiers chargés ne contiennent que des photos.' },
  trash: { title: 'La corbeille est vide', text: 'Les éléments mis à la corbeille sont simplement masqués : vos fichiers ne sont jamais supprimés du disque.' },
};

function ViewFallback({ error, resetErrorBoundary }: { error: unknown; resetErrorBoundary: () => void }) {
  return (
    <EmptyView
      title="Cette page n’a pas pu s’afficher"
      action={
        <Button variant="primary" onClick={resetErrorBoundary}>
          Réessayer
        </Button>
      }
    >
      {error instanceof Error ? error.message : 'Erreur inconnue.'}
    </EmptyView>
  );
}

function ViewerFallback({ resetErrorBoundary }: { error: unknown; resetErrorBoundary: () => void }) {
  return (
    <div role="alertdialog" className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-[#0d100f] p-6 text-center text-white">
      <p className="font-display text-2xl font-semibold tracking-tight">Cet élément n’a pas pu s’afficher</p>
      <p className="max-w-md text-white/65">Le fichier est peut-être endommagé ou dans un format que le navigateur ne lit pas.</p>
      <Button variant="primary" onClick={resetErrorBoundary}>
        Revenir à la galerie
      </Button>
    </div>
  );
}

export default function App() {
  const notify = useToast();
  const { confirm, prompt } = useDialogs();
  const library = useLibrary(notify);
  const [settings, setSettings] = usePersistentState('settings', loadSettings);
  useTheme(settings.theme);

  const [requestedView, setViewState] = useState<ViewId>('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [menuOpen, setMenuOpen] = useState(false);
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const lastSelectedRef = useRef<string | null>(null);
  const [viewer, setViewer] = useState<{ ids: string[]; index: number; inTrash: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const setView = useCallback((next: ViewId) => {
    setViewState(next);
    setSelection(null);
    window.scrollTo({ top: 0 });
  }, []);

  const openFolderPicker = useCallback(() => folderInputRef.current?.click(), []);

  // ---------------------------------------------------------------------------
  // Données affichées
  // ---------------------------------------------------------------------------

  const { items, hidden, excluded, trash, favorites, albums, importSources } = library;

  const visible = useMemo(() => items.filter((item) => !hidden.has(item.id) && !isExcluded(item.id, excluded)), [items, hidden, excluded]);
  const active = useMemo(() => visible.filter((item) => !trash.has(item.id)), [visible, trash]);
  const trashed = useMemo(() => visible.filter((item) => trash.has(item.id)), [visible, trash]);
  const loadedItems = useMemo(() => items.filter((item) => !hidden.has(item.id)), [items, hidden]);

  const albumId = requestedView.startsWith('album:') ? requestedView.slice('album:'.length) : null;
  const currentAlbum = albumId ? (albums.find((album) => album.id === albumId) ?? null) : null;
  // Un album supprimé entre-temps renvoie vers la vue principale.
  const view: ViewId = albumId && !currentAlbum ? 'all' : requestedView;

  const viewItems = useMemo(() => {
    if (view === 'trash') return trashed;
    if (currentAlbum) return filterByView(active, 'album', { favorites, albumIds: new Set(currentAlbum.mediaIds) });
    if (view === 'settings' || view === 'folders' || view.startsWith('album:')) return [];
    return filterByView(active, view as CoreViewId, { favorites });
  }, [view, trashed, active, currentAlbum, favorites]);

  const searched = useMemo(() => searchItems(viewItems, deferredQuery), [viewItems, deferredQuery]);
  const sorted = useMemo(() => sortItems(searched, settings.sort), [searched, settings.sort]);
  const groups = useMemo(() => groupItems(sorted, settings.sort), [sorted, settings.sort]);

  const counts = useMemo(() => {
    const result: Partial<Record<CoreViewId, number>> = { all: active.length, trash: trashed.length };
    for (const id of ['favorites', 'recent', 'photos', 'videos', 'screenshots'] as const) {
      result[id] = filterByView(active, id, { favorites }).length;
    }
    return result;
  }, [active, trashed, favorites]);

  const albumCounts = useMemo(() => {
    const activeIds = new Set(active.map((item) => item.id));
    return new Map(albums.map((album) => [album.id, album.mediaIds.filter((id) => activeIds.has(id)).length]));
  }, [albums, active]);

  const librarySummary = useMemo(() => ({ count: loadedItems.length, size: loadedItems.reduce((sum, item) => sum + item.size, 0) }), [loadedItems]);

  const isGalleryView = GALLERY_VIEWS.has(view as CoreViewId) || currentAlbum !== null;
  const isPlaces = view === 'places';
  const hasLibrary = items.length > 0;

  // ---------------------------------------------------------------------------
  // Visionneuse
  // ---------------------------------------------------------------------------

  const itemsById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  const openViewer = useCallback(
    (list: MediaItem[], item: MediaItem) => {
      const index = list.findIndex((entry) => entry.id === item.id);
      if (index !== -1) setViewer({ ids: list.map((entry) => entry.id), index, inTrash: view === 'trash' });
    },
    [view],
  );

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
  // Sélection
  // ---------------------------------------------------------------------------

  const toggleSelect = useCallback(
    (item: MediaItem, gesture: SelectGesture, context: MediaItem[] = sorted) => {
      // Lu avant la mise à jour : la fonction passée à setSelection s'exécute plus tard.
      const last = lastSelectedRef.current;
      setSelection((current) => {
        const next = new Set(current ?? []);
        if (gesture.shiftKey && last && last !== item.id) {
          const from = context.findIndex((entry) => entry.id === last);
          const to = context.findIndex((entry) => entry.id === item.id);
          if (from !== -1 && to !== -1) {
            const [start, end] = from < to ? [from, to] : [to, from];
            for (const entry of context.slice(start, end + 1)) next.add(entry.id);
            return next;
          }
        }
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
        return next;
      });
      lastSelectedRef.current = item.id;
    },
    [sorted],
  );

  const selectedIds = useMemo(() => (selection ? Array.from(selection) : []), [selection]);
  const clearSelection = useCallback(() => setSelection(null), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (viewer || isTyping(event.target) || document.querySelector('[role="dialog"]')) return;
      if (event.key === 'Escape' && selection) {
        setSelection(null);
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a' && isGalleryView && sorted.length > 0) {
        event.preventDefault();
        setSelection(new Set(sorted.map((item) => item.id)));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewer, selection, isGalleryView, sorted]);

  // ---------------------------------------------------------------------------
  // Glisser-déposer de dossiers
  // ---------------------------------------------------------------------------

  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth += 1;
      setDragging(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event) || !event.dataTransfer) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      fromDataTransfer(event.dataTransfer)
        .then((sources) => {
          if (sources.length === 0) notify({ tone: 'info', title: 'Rien à ajouter', description: 'Déposez un dossier contenant des photos ou des vidéos.' });
          else importSources(sources);
        })
        .catch(() => notify({ tone: 'error', title: 'Le dossier déposé n’a pas pu être lu', description: 'Essayez avec le bouton « Ajouter un dossier ».' }));
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [importSources, notify]);

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  const albumNameIsFree = (name: string, exceptId?: string) =>
    albums.some((album) => album.id !== exceptId && album.name.toLocaleLowerCase('fr') === name.toLocaleLowerCase('fr')) ? 'Un album porte déjà ce nom.' : null;

  const createAlbum = async (mediaIds: string[] = []) => {
    const name = await prompt({ title: 'Nouvel album', label: 'Nom de l’album', confirmLabel: 'Créer l’album', placeholder: 'Vacances 2024', validate: (value) => albumNameIsFree(value) });
    if (!name) return;
    const album = library.createAlbum(name, mediaIds);
    if (mediaIds.length > 0) {
      setSelection(null);
      notify({ tone: 'success', title: `Album « ${album.name} » créé`, description: `${formatCount(mediaIds.length, 'élément ajouté', 'éléments ajoutés')}.` });
    } else {
      setView(`album:${album.id}`);
    }
  };

  const renameAlbum = async () => {
    if (!currentAlbum) return;
    const name = await prompt({
      title: 'Renommer l’album',
      label: 'Nom de l’album',
      confirmLabel: 'Renommer',
      initialValue: currentAlbum.name,
      validate: (value) => albumNameIsFree(value, currentAlbum.id),
    });
    if (name) library.renameAlbum(currentAlbum.id, name);
  };

  const deleteAlbum = async () => {
    if (!currentAlbum) return;
    const ok = await confirm({
      title: `Supprimer l’album « ${currentAlbum.name} » ?`,
      message: 'Les photos restent dans la bibliothèque ; seul l’album disparaît.',
      confirmLabel: 'Supprimer l’album',
      danger: true,
    });
    if (!ok) return;
    library.deleteAlbum(currentAlbum.id);
    setView('all');
  };

  const deletePermanently = async (ids: string[]) => {
    const ok = await confirm({
      title: `Supprimer définitivement ${formatCount(ids.length, 'élément')} ?`,
      message:
        'Ils ne seront plus affichés dans MetaMap, même si vous rouvrez leur dossier. Les fichiers restent sur votre disque, et vous pourrez les réafficher depuis les Réglages.',
      confirmLabel: 'Supprimer définitivement',
      danger: true,
    });
    if (!ok) return false;
    library.hidePermanently(ids);
    setSelection(null);
    return true;
  };

  const emptyTrash = async () => {
    if (trashed.length > 0) await deletePermanently(trashed.map((item) => item.id));
  };

  const clearLibrary = async () => {
    const ok = await confirm({
      title: 'Décharger toute la bibliothèque ?',
      message: 'Les dossiers chargés seront retirés de MetaMap. Vos fichiers, favoris, albums et réglages sont conservés.',
      confirmLabel: 'Tout décharger',
      danger: true,
    });
    if (ok) {
      library.clearLibrary();
      setView('all');
    }
  };

  const downloadSelection = () => {
    const chosen = selectedIds.map((id) => itemsById.get(id)).filter((item): item is MediaItem => item !== undefined);
    if (chosen.length > MAX_DOWNLOADS) {
      notify({ tone: 'info', title: `Sélectionnez au plus ${MAX_DOWNLOADS} éléments`, description: 'Au-delà, le navigateur bloque les téléchargements multiples.' });
      return;
    }
    void downloadFiles(chosen.map((item) => ({ file: item.file, name: item.name })));
  };

  // ---------------------------------------------------------------------------
  // Rendu
  // ---------------------------------------------------------------------------

  const title = currentAlbum ? currentAlbum.name : view === 'settings' ? 'Réglages' : NAV_LABELS[view as CoreViewId];
  const allSelectedFavorites = selectedIds.length > 0 && selectedIds.every((id) => favorites.has(id));
  const totalSize = useMemo(() => sorted.reduce((sum, item) => sum + item.size, 0), [sorted]);

  const renderGallery = () => {
    if (!hasLibrary) {
      return library.importStatus ? (
        <EmptyView icon={<Loader2 className="animate-spin" />} title={`Lecture de « ${library.importStatus.folder} »`}>
          {library.importStatus.current.toLocaleString('fr-FR')} sur {library.importStatus.total.toLocaleString('fr-FR')} fichiers. Les photos s’afficheront dès la fin de la lecture.
        </EmptyView>
      ) : (
        <Welcome onAddFolder={openFolderPicker} />
      );
    }

    const empty = sorted.length === 0;
    return (
      <div className="px-4 pt-1 pb-16 sm:px-6">
        <div className="mb-6 flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
          <p className="text-sm text-muted tabular-nums">
            {deferredQuery
              ? `${formatCount(sorted.length, 'résultat')} pour « ${deferredQuery} »`
              : `${formatCount(sorted.length, 'élément')}, ${formatBytes(totalSize)}`}
          </p>
          {view === 'trash' && trashed.length > 0 && (
            <>
              <p className="text-sm text-muted">Les fichiers ne sont jamais supprimés de votre disque.</p>
              <Button size="sm" variant="danger-soft" className="ml-auto" icon={<Trash2 className="size-4" />} onClick={emptyTrash}>
                Vider la corbeille
              </Button>
            </>
          )}
          {currentAlbum && (
            <div className="ml-auto">
              <Menu
                trigger={({ toggle }) => (
                  <Button size="sm" variant="ghost" icon={<MoreHorizontal className="size-4" />} onClick={toggle}>
                    Album
                  </Button>
                )}
              >
                {(close) => (
                  <>
                    <MenuItem
                      icon={<Pencil />}
                      onSelect={() => {
                        close();
                        void renameAlbum();
                      }}
                    >
                      Renommer
                    </MenuItem>
                    <MenuItem
                      icon={<Trash2 />}
                      danger
                      onSelect={() => {
                        close();
                        void deleteAlbum();
                      }}
                    >
                      Supprimer l’album
                    </MenuItem>
                  </>
                )}
              </Menu>
            </div>
          )}
        </div>

        {empty ? (
          deferredQuery ? (
            <EmptyView icon={<SearchX />} title="Aucun résultat">
              Essayez un autre mot : un nom de fichier, un dossier, un mois (« juillet 2023 »), un appareil ou un format (« heic »).
            </EmptyView>
          ) : currentAlbum ? (
            <EmptyView icon={<FolderOpen />} title="Cet album est vide">
              Sélectionnez des photos dans la galerie, puis choisissez « Ajouter à un album ».
            </EmptyView>
          ) : (
            <EmptyView icon={<Images />} title={EMPTY_MESSAGES[view as CoreViewId]?.title ?? 'Rien à afficher'}>
              {EMPTY_MESSAGES[view as CoreViewId]?.text}
            </EmptyView>
          )
        ) : (
          <Gallery
            groups={groups}
            favorites={favorites}
            selection={selection}
            badges={settings.badges}
            onOpen={(item) => openViewer(sorted, item)}
            onToggleSelect={toggleSelect}
          />
        )}
      </div>
    );
  };

  const renderContent = () => {
    if (view === 'settings') {
      return (
        <SettingsView
          settings={settings}
          onChange={setSettings}
          hiddenCount={hidden.size}
          onUnhideAll={library.unhideAll}
          libraryCount={items.length}
          onClearLibrary={clearLibrary}
        />
      );
    }
    if (view === 'folders') {
      return <FoldersView items={loadedItems} excluded={excluded} onSetExcluded={library.setFolderExcluded} onRemoveRoot={library.removeFolder} onAddFolder={openFolderPicker} />;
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
            onOpen={openViewer}
            onToggleSelect={toggleSelect}
          />
        </Suspense>
      );
    }
    return renderGallery();
  };

  return (
    <div className="flex min-h-screen">
      <Sidebar
        view={view}
        nav={settings.nav}
        counts={counts}
        albums={albums}
        albumCounts={albumCounts}
        library={librarySummary}
        open={menuOpen}
        onNavigate={(next) => {
          setView(next);
          setQuery('');
        }}
        onCreateAlbum={() => void createAlbum()}
        onClose={() => setMenuOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b border-line bg-paper/92 backdrop-blur-md">
          {selection ? (
            <SelectionBar
              count={selection.size}
              total={sorted.length}
              inTrash={view === 'trash'}
              currentAlbum={currentAlbum}
              albums={albums}
              allFavorites={allSelectedFavorites}
              onClear={clearSelection}
              onSelectAll={() => setSelection(new Set(sorted.map((item) => item.id)))}
              onFavorite={(value) => library.setFavorite(selectedIds, value)}
              onAddToAlbum={(id) => {
                library.addToAlbum(id, selectedIds);
                const album = albums.find((entry) => entry.id === id);
                notify({ tone: 'success', title: `${formatCount(selectedIds.length, 'élément ajouté', 'éléments ajoutés')} à « ${album?.name ?? 'l’album'} »` });
                setSelection(null);
              }}
              onAddToNewAlbum={() => void createAlbum(selectedIds)}
              onRemoveFromAlbum={() => {
                if (!currentAlbum) return;
                library.removeFromAlbum(currentAlbum.id, selectedIds);
                setSelection(null);
              }}
              onDownload={downloadSelection}
              onTrash={() => {
                library.moveToTrash(selectedIds);
                setSelection(null);
              }}
              onRestore={() => {
                library.restore(selectedIds);
                notify({ tone: 'success', title: `${formatCount(selectedIds.length, 'élément restauré', 'éléments restaurés')}` });
                setSelection(null);
              }}
              onDeletePermanently={() => void deletePermanently(selectedIds)}
            />
          ) : (
            <TopBar
              title={title}
              query={query}
              onQueryChange={setQuery}
              showSearch={hasLibrary && (isGalleryView || isPlaces)}
              sort={settings.sort}
              onSortChange={(sort) => setSettings((current) => ({ ...current, sort }))}
              showSort={hasLibrary && isGalleryView}
              canSelect={hasLibrary && (isGalleryView || isPlaces) && sorted.length > 0}
              onStartSelection={() => setSelection(new Set())}
              onAddFolder={openFolderPicker}
              onOpenMenu={() => setMenuOpen(true)}
              importStatus={library.importStatus}
              onCancelImport={library.cancelImport}
            />
          )}
        </header>

        <main className="min-w-0 flex-1">
          <ErrorBoundary FallbackComponent={ViewFallback} resetKeys={[view]}>
            {renderContent()}
          </ErrorBoundary>
        </main>
      </div>

      <FolderPicker inputRef={folderInputRef} onFiles={(files) => library.importSources(fromFileList(files))} />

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
          />
        </ErrorBoundary>
      )}

      {dragging && <DropOverlay />}
    </div>
  );
}
