import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import type { Album, MediaItem } from '../../types';
import { keepMarks, matchesMark, renameMarks, validateMarks, withMarks, type FileMarks } from '../../lib/fileMarks';
import { formatCount } from '../../lib/format';
import { renamePrefix } from '../../lib/linkedFolders';
import { renamePlaceIds, snapshotPlaces, validateManualPlaces, withPlaces, type ManualPlace, type ManualPlaces } from '../../lib/manualPlaces';
import { isStringArray, readStored, usePersistentState } from '../../lib/storage';
import { createId } from '../../lib/utils';
import type { ToastInput } from '../../components/ui/Toaster';
import type { RecordUndo, UndoEntry } from './useUndoStack';

/**
 * Ce que l'utilisateur range lui-même, enregistré d'une session à l'autre : favoris, corbeille,
 * éléments supprimés (version web), albums et lieux ajoutés à la main. Chaque action peut être
 * défaite (⌘Z).
 */

function validateAlbums(value: unknown): Album[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((album): album is Record<string, unknown> => typeof album === 'object' && album !== null)
    .filter((album) => typeof album.id === 'string' && typeof album.name === 'string')
    .map((album) => ({
      id: album.id as string,
      name: album.name as string,
      mediaIds: isStringArray(album.mediaIds) ?? [],
      createdAt: typeof album.createdAt === 'number' ? album.createdAt : undefined,
    }));
}

const loadIdList = (key: string) => () => readStored<string[]>(key, [], isStringArray);

/** Liste sans doublon augmentée de `ids`. */
const union = (list: string[], ids: string[]) => Array.from(new Set([...list, ...ids]));
const without = (list: string[], ids: string[]) => {
  const set = new Set(ids);
  return list.filter((id) => !set.has(id));
};

interface CollectionsOptions {
  record: RecordUndo;
  undoEntry: (entry: UndoEntry) => boolean;
  notifyRef: RefObject<(toast: ToastInput) => void>;
  /** Éléments lus dans les dossiers, et leur valeur courante pour les actions. */
  items: MediaItem[];
  itemsRef: RefObject<MediaItem[]>;
}

export function useCollections({ record, undoEntry, notifyRef, items, itemsRef }: CollectionsOptions) {
  const [favoriteList, setFavoriteList] = usePersistentState('favorites', loadIdList('favorites'));
  const [trashList, setTrashList] = usePersistentState('trash', loadIdList('trash'));
  // Quel fichier était visé par chaque entrée de la corbeille (voir lib/fileMarks.ts).
  const [trashMarks, setTrashMarks] = usePersistentState<FileMarks>('trashMarks', () =>
    keepMarks(readStored('trashMarks', {}, validateMarks), new Set(readStored<string[]>('trash', [], isStringArray))),
  );
  const [hiddenList, setHiddenList] = usePersistentState('hidden', loadIdList('hidden'));
  const [albums, setAlbums] = usePersistentState<Album[]>('albums', () => readStored('albums', [], validateAlbums));
  const [manualPlaces, setManualPlaces] = usePersistentState<ManualPlaces>('manualPlaces', () => readStored('manualPlaces', {}, validateManualPlaces));

  const favorites = useMemo(() => new Set(favoriteList), [favoriteList]);
  /** Sans les éléments qui ne sont pas le fichier mis à la corbeille (autre carte, mêmes noms). */
  const trash = useMemo(() => {
    const ids = new Set(trashList);
    for (const item of items) {
      if (ids.has(item.id) && trashMarks[item.id] && !matchesMark(item, trashMarks[item.id])) ids.delete(item.id);
    }
    return ids;
  }, [items, trashList, trashMarks]);
  const hidden = useMemo(() => new Set(hiddenList), [hiddenList]);

  // Valeurs courantes lues par les actions pour savoir ce qu'elles changent (et donc quoi annuler).
  const favoritesRef = useRef(favorites);
  const trashRef = useRef(trash);
  const marksRef = useRef(trashMarks);
  const hiddenRef = useRef(hiddenList);
  const albumsRef = useRef(albums);
  const placesRef = useRef(manualPlaces);
  useEffect(() => {
    favoritesRef.current = favorites;
    trashRef.current = trash;
    marksRef.current = trashMarks;
    hiddenRef.current = hiddenList;
    albumsRef.current = albums;
    placesRef.current = manualPlaces;
  }, [favorites, trash, trashMarks, hiddenList, albums, manualPlaces]);

  /** Dossier renommé dans la bibliothèque : ses identifiants changent partout. */
  const renameIds = useCallback(
    (from: string, to: string) => {
      const rename = (list: string[]) => list.map((id) => renamePrefix(id, from, to));
      setFavoriteList(rename);
      setTrashList(rename);
      setTrashMarks((previous) => renameMarks(previous, (id) => renamePrefix(id, from, to)));
      setHiddenList(rename);
      setAlbums((previous) => previous.map((album) => ({ ...album, mediaIds: rename(album.mediaIds) })));
      setManualPlaces((previous) => renamePlaceIds(previous, (id) => renamePrefix(id, from, to)));
    },
    [setAlbums, setFavoriteList, setHiddenList, setManualPlaces, setTrashList, setTrashMarks],
  );

  /** Entrées de la corbeille d'avant les repères : le premier fichier trouvé à cet endroit fait foi. */
  const markTrashed = useCallback(
    (found: readonly MediaItem[]) => {
      const unmarked = found.filter((item) => trashRef.current.has(item.id) && !marksRef.current[item.id]);
      setTrashMarks((previous) => withMarks(previous, unmarked));
    },
    [setTrashMarks],
  );

  /** Fichiers partis du disque (Corbeille du Mac) : on les oublie partout. */
  const purgeIds = useCallback(
    (ids: ReadonlySet<string>) => {
      const purge = (list: string[]) => list.filter((id) => !ids.has(id));
      setTrashList(purge);
      setTrashMarks((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => !ids.has(id))));
      setFavoriteList(purge);
      setHiddenList(purge);
      setAlbums((previous) => previous.map((album) => ({ ...album, mediaIds: purge(album.mediaIds) })));
      setManualPlaces((previous) => withPlaces(previous, [...ids].map((id) => [id, null])));
    },
    [setAlbums, setFavoriteList, setHiddenList, setManualPlaces, setTrashList, setTrashMarks],
  );

  // -------------------------------------------------------------------------
  // Corbeille et éléments masqués
  // -------------------------------------------------------------------------

  const restore = useCallback(
    (ids: string[]) => {
      const restored = ids.filter((id) => trashRef.current.has(id));
      if (restored.length === 0) return;
      setTrashList((previous) => without(previous, restored));
      record(`Restauration de ${formatCount(restored.length, 'élément')}`, () => setTrashList((previous) => union(previous, restored)));
    },
    [record, setTrashList],
  );

  const moveToTrash = useCallback(
    (ids: string[]) => {
      const added = ids.filter((id) => !trashRef.current.has(id));
      if (added.length === 0) return;
      const wanted = new Set(added);
      const files = itemsRef.current.filter((item) => wanted.has(item.id));
      setTrashMarks((previous) => withMarks(previous, files));
      setTrashList((previous) => union(previous, added));
      const entry = record(`Mise à la corbeille de ${formatCount(added.length, 'élément')}`, () => setTrashList((previous) => without(previous, added)));
      notifyRef.current({
        tone: 'info',
        title: `${formatCount(added.length, 'élément placé', 'éléments placés')} dans la corbeille`,
        action: { label: 'Annuler', onClick: () => undoEntry(entry) },
      });
    },
    [itemsRef, notifyRef, record, setTrashList, setTrashMarks, undoEntry],
  );

  /** Version web : on ne peut pas supprimer de fichier, on les masque pour de bon. */
  const hidePermanently = useCallback(
    (ids: string[]) => {
      const hiddenBefore = new Set(hiddenRef.current);
      const newlyHidden = ids.filter((id) => !hiddenBefore.has(id));
      const fromTrash = ids.filter((id) => trashRef.current.has(id));
      setHiddenList((previous) => union(previous, ids));
      setTrashList((previous) => without(previous, ids));
      record(`Suppression de ${formatCount(ids.length, 'élément')}`, () => {
        setHiddenList((previous) => without(previous, newlyHidden));
        setTrashList((previous) => union(previous, fromTrash));
      });
    },
    [record, setHiddenList, setTrashList],
  );

  const unhideAll = useCallback(() => {
    const before = hiddenRef.current;
    setHiddenList([]);
    record('Réaffichage des éléments supprimés', () => setHiddenList(before));
  }, [record, setHiddenList]);

  // -------------------------------------------------------------------------
  // Favoris
  // -------------------------------------------------------------------------

  const setFavorite = useCallback(
    (ids: string[], value: boolean) => {
      const changed = ids.filter((id) => favoritesRef.current.has(id) !== value);
      if (changed.length === 0) return;
      setFavoriteList((previous) => (value ? union(previous, changed) : without(previous, changed)));
      record(
        value ? `Ajout de ${formatCount(changed.length, 'élément')} aux favoris` : `Retrait de ${formatCount(changed.length, 'élément')} des favoris`,
        () => setFavoriteList((previous) => (value ? without(previous, changed) : union(previous, changed))),
      );
    },
    [record, setFavoriteList],
  );

  const toggleFavorite = useCallback((id: string) => setFavorite([id], !favoritesRef.current.has(id)), [setFavorite]);

  // -------------------------------------------------------------------------
  // Albums
  // -------------------------------------------------------------------------

  /** Change les photos d'un album. */
  const editAlbumMedia = useCallback(
    (albumId: string, edit: (mediaIds: string[]) => string[]) =>
      setAlbums((previous) => previous.map((album) => (album.id === albumId ? { ...album, mediaIds: edit(album.mediaIds) } : album))),
    [setAlbums],
  );

  const createAlbum = useCallback(
    (name: string, mediaIds: string[] = []): Album => {
      const album: Album = { id: createId(), name: name.trim(), mediaIds: Array.from(new Set(mediaIds)), createdAt: Date.now() };
      setAlbums((previous) => [...previous, album]);
      record(`Création de l’album « ${album.name} »`, () => setAlbums((previous) => previous.filter((entry) => entry.id !== album.id)));
      return album;
    },
    [record, setAlbums],
  );

  const renameAlbum = useCallback(
    (id: string, name: string) => {
      const before = albumsRef.current.find((album) => album.id === id)?.name;
      if (before === undefined || before === name.trim()) return;
      const rename = (value: string) => setAlbums((previous) => previous.map((album) => (album.id === id ? { ...album, name: value } : album)));
      rename(name.trim());
      record(`Renommage de l’album « ${before} »`, () => rename(before));
    },
    [record, setAlbums],
  );

  const deleteAlbum = useCallback(
    (id: string) => {
      const index = albumsRef.current.findIndex((album) => album.id === id);
      if (index === -1) return;
      const album = albumsRef.current[index];
      setAlbums((previous) => previous.filter((entry) => entry.id !== id));
      record(`Suppression de l’album « ${album.name} »`, () =>
        setAlbums((previous) => [...previous.slice(0, index), album, ...previous.slice(index)].filter((entry, position, list) => list.findIndex((other) => other.id === entry.id) === position)),
      );
    },
    [record, setAlbums],
  );

  const addToAlbum = useCallback(
    (albumId: string, ids: string[]) => {
      const album = albumsRef.current.find((entry) => entry.id === albumId);
      if (!album) return;
      const present = new Set(album.mediaIds);
      const added = ids.filter((id) => !present.has(id));
      if (added.length === 0) return;
      editAlbumMedia(albumId, (mediaIds) => union(mediaIds, added));
      record(`Ajout de ${formatCount(added.length, 'élément')} à « ${album.name} »`, () => editAlbumMedia(albumId, (mediaIds) => without(mediaIds, added)));
    },
    [editAlbumMedia, record],
  );

  const removeFromAlbum = useCallback(
    (albumId: string, ids: string[]) => {
      const album = albumsRef.current.find((entry) => entry.id === albumId);
      if (!album) return;
      const present = new Set(album.mediaIds);
      const removed = ids.filter((id) => present.has(id));
      if (removed.length === 0) return;
      editAlbumMedia(albumId, (mediaIds) => without(mediaIds, removed));
      record(`Retrait de ${formatCount(removed.length, 'élément')} de « ${album.name} »`, () => editAlbumMedia(albumId, (mediaIds) => union(mediaIds, removed)));
    },
    [editAlbumMedia, record],
  );

  // -------------------------------------------------------------------------
  // Lieux ajoutés à la main
  // -------------------------------------------------------------------------

  /** Donne un lieu aux éléments (null : retire le lieu ajouté, le GPS du fichier revient s'il existe). */
  const setManualPlace = useCallback(
    (ids: string[], place: ManualPlace | null) => {
      if (ids.length === 0) return;
      const before = snapshotPlaces(placesRef.current, ids);
      if (place === null && before.every(([, previous]) => previous === null)) return;
      setManualPlaces((previous) => withPlaces(previous, ids.map((id) => [id, place])));
      const count = formatCount(ids.length, 'élément');
      record(place ? `Ajout du lieu de ${count}` : `Retrait du lieu ajouté de ${count}`, () => setManualPlaces((previous) => withPlaces(previous, before)));
    },
    [record, setManualPlaces],
  );

  return {
    favorites,
    trash,
    hidden,
    albums,
    manualPlaces,
    renameIds,
    purgeIds,
    markTrashed,
    moveToTrash,
    restore,
    hidePermanently,
    unhideAll,
    toggleFavorite,
    setFavorite,
    createAlbum,
    renameAlbum,
    deleteAlbum,
    addToAlbum,
    removeFromAlbum,
    setManualPlace,
  };
}
