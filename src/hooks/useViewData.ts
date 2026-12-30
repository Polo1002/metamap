import { useMemo } from 'react';
import type { CoreViewId, SortOption, ViewId } from '../types';
import type { BlurLevel, CleanupGalleryId } from '../lib/cleanup';
import { COLLECTIONS } from '../lib/collections';
import { applyFilters, countFilters, type QuickFilters } from '../lib/filters';
import { filterByView, groupItems, searchItems, sortItems } from '../lib/library';
import { isExcluded } from '../lib/paths';
import { useAutoCollections } from './useAutoCollections';
import { useCleanup, useFilesToSort, useUnreadable } from './useCleanup';
import { useContentSearch } from './useContentSearch';
import type { Library } from './useLibrary';

const CLEANUP_GALLERIES: readonly string[] = ['blurry', 'heavy', 'short', 'small', 'documents'] satisfies CleanupGalleryId[];

/** Vues affichées en galerie (les autres ont leur propre page : carte, dossiers, ménage, réglages). */
const GALLERY_VIEWS = new Set<CoreViewId>(['all', 'recent', 'favorites', 'screenshots', 'photos', 'videos', 'trash']);

/**
 * Ce qu'affiche la vue demandée : éléments visibles (hors dossiers masqués), vue, filtres rapides,
 * recherche, tri et regroupement, plus les nombres de la barre latérale.
 */
export function useViewData(library: Library, requestedView: ViewId, filters: QuickFilters, query: string, sort: SortOption, blur: BlurLevel) {
  const { items, hidden, excluded, trash, favorites, albums, kept } = library;

  const visible = useMemo(() => items.filter((item) => !hidden.has(item.id) && !isExcluded(item.id, excluded)), [items, hidden, excluded]);
  const files = useFilesToSort();
  const broken = useUnreadable(visible, files);
  const active = useMemo(() => visible.filter((item) => !trash.has(item.id) && !broken.has(item.id)), [visible, trash, broken]);
  const unreadable = useMemo(() => visible.filter((item) => broken.has(item.id) && !trash.has(item.id)), [visible, trash, broken]);
  const cleanup = useCleanup(active, files, blur, kept);
  const trashed = useMemo(() => visible.filter((item) => trash.has(item.id)), [visible, trash]);
  const loadedItems = useMemo(() => items.filter((item) => !hidden.has(item.id)), [items, hidden]);
  const itemsById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  const albumId = requestedView.startsWith('album:') ? requestedView.slice('album:'.length) : null;
  const currentAlbum = albumId ? (albums.find((album) => album.id === albumId) ?? null) : null;
  // Un album supprimé entre-temps renvoie vers la vue principale.
  const view: ViewId = albumId && !currentAlbum ? 'all' : requestedView;

  const collectionId = view.startsWith('collection:') ? view.slice('collection:'.length) : null;
  const collections = useAutoCollections(active, view === 'explore' || collectionId !== null);

  const cleanupId = view.startsWith('cleanup:') ? view.slice('cleanup:'.length) : null;
  const cleanupGallery = cleanupId && CLEANUP_GALLERIES.includes(cleanupId) ? (cleanupId as CleanupGalleryId) : null;

  const viewItems = useMemo(() => {
    if (view === 'trash') return trashed;
    if (currentAlbum) return filterByView(active, 'album', { favorites, albumIds: new Set(currentAlbum.mediaIds) });
    if (collectionId) return collections.itemsOf(collectionId);
    if (cleanupGallery) return cleanup[cleanupGallery];
    if (view === 'cleanup:unreadable') return unreadable;
    if (view === 'settings' || view === 'explore' || view === 'folders' || view === 'cleanup' || view.startsWith('album:') || view.startsWith('cleanup:')) return [];
    return filterByView(active, view as CoreViewId, { favorites });
  }, [view, trashed, active, currentAlbum, collectionId, collections, favorites, cleanup, cleanupGallery, unreadable]);

  const filterCounts = useMemo(() => countFilters(viewItems, favorites), [viewItems, favorites]);
  const filtered = useMemo(() => applyFilters(viewItems, filters, favorites), [viewItems, filters, favorites]);
  const search = useContentSearch(query);
  const searched = useMemo(() => searchItems(filtered, search.needs, search.found), [filtered, search]);
  // Ménage : chaque sorte a son ordre (la plus floue, la plus lourde d'abord), sans découpage par mois.
  const ownOrder = cleanupId !== null;
  const sorted = useMemo(() => (ownOrder ? searched : sortItems(searched, sort)), [searched, sort, ownOrder]);
  const groups = useMemo(() => groupItems(sorted, ownOrder ? 'size-desc' : sort), [sorted, sort, ownOrder]);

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

  return {
    view,
    currentAlbum,
    active,
    trashed,
    loadedItems,
    itemsById,
    viewItems,
    filterCounts,
    filtered,
    sorted,
    groups,
    counts,
    albumCounts,
    librarySummary,
    cleanup,
    cleanupId,
    cleanupGallery,
    unreadable,
    collections: collections.shown,
    collection: COLLECTIONS.find((collection) => collection.id === collectionId) ?? null,
    /** Recherche à laquelle répondent les éléments affichés. */
    shownQuery: search.query,
    isGalleryView: GALLERY_VIEWS.has(view as CoreViewId) || currentAlbum !== null || collectionId !== null || cleanupGallery !== null,
    isPlaces: view === 'places',
    hasLibrary: items.length > 0,
  };
}

export type ViewData = ReturnType<typeof useViewData>;
