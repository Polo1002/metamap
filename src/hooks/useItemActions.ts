import type { Album, MediaItem, ViewId } from '../types';
import { buildCsv, csvFileName } from '../lib/exportCsv';
import { formatCount } from '../lib/format';
import { loadCityIndex } from '../lib/places';
import { downloadBlob, downloadFiles } from '../lib/utils';
import { copyFilesToFolder, isDesktopApp, revealInFinder, saveTextFile, type TrashProblem } from '../platform/desktop';
import type { useDialogs } from '../components/ui/Dialog';
import type { ToastInput } from '../components/ui/Toaster';
import type { Library } from './useLibrary';

/** Pourquoi des fichiers sont restés en place au lieu d'aller dans la Corbeille du Mac. */
const TRASH_PROBLEMS: Array<[TrashProblem, string]> = [
  ['changed', 'Ce ne sont plus les fichiers que MetaMap a lus (modifiés, ou autre carte du même nom) : actualisez les dossiers (⌘R).'],
  ['missing', 'Leur disque est peut-être débranché.'],
  ['refused', 'Ils sont peut-être verrouillés ou sur un disque en lecture seule.'],
];

/** Au-delà, le navigateur bloque les téléchargements multiples. */
const MAX_DOWNLOADS = 50;

interface ItemActionsOptions {
  library: Library;
  itemsById: ReadonlyMap<string, MediaItem>;
  currentAlbum: Album | null;
  trashed: MediaItem[];
  notify: (toast: ToastInput) => void;
  dialogs: ReturnType<typeof useDialogs>;
  clearSelection: () => void;
  /** Quitte la sélection si l'action portait sur toute la sélection. */
  leaveSelectionIfAll: (ids: string[]) => void;
  setView: (view: ViewId) => void;
}

/**
 * Actions sur des éléments, communes à la barre de sélection, au clic droit, au glisser vers la
 * barre latérale et à la palette : albums, corbeille, export des informations, copie.
 */
export function useItemActions({ library, itemsById, currentAlbum, trashed, notify, dialogs, clearSelection, leaveSelectionIfAll, setView }: ItemActionsOptions) {
  const { confirm, prompt } = dialogs;
  const { albums } = library;
  const pick = (ids: string[]) => ids.map((id) => itemsById.get(id)).filter((item): item is MediaItem => item !== undefined);

  const albumNameIsFree = (name: string, exceptId?: string) =>
    albums.some((album) => album.id !== exceptId && album.name.toLocaleLowerCase('fr') === name.toLocaleLowerCase('fr')) ? 'Un album porte déjà ce nom.' : null;

  const createAlbum = async (mediaIds: string[] = []) => {
    const name = await prompt({ title: 'Nouvel album', label: 'Nom de l’album', confirmLabel: 'Créer l’album', placeholder: 'Vacances 2024', validate: (value) => albumNameIsFree(value) });
    if (!name) return;
    const album = library.createAlbum(name, mediaIds);
    if (mediaIds.length > 0) {
      clearSelection();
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

  const addIdsToAlbum = (albumId: string, ids: string[]) => {
    library.addToAlbum(albumId, ids);
    const album = albums.find((entry) => entry.id === albumId);
    notify({ tone: 'success', title: `${formatCount(ids.length, 'élément ajouté', 'éléments ajoutés')} à « ${album?.name ?? 'l’album'} »` });
    leaveSelectionIfAll(ids);
  };

  const removeIdsFromAlbum = (ids: string[]) => {
    if (!currentAlbum) return;
    library.removeFromAlbum(currentAlbum.id, ids);
    leaveSelectionIfAll(ids);
  };

  const addIdsToFavorites = (ids: string[]) => {
    library.setFavorite(ids, true);
    notify({ tone: 'success', title: `${formatCount(ids.length, 'élément ajouté', 'éléments ajoutés')} aux favoris` });
  };

  const trashIds = (ids: string[]) => {
    library.moveToTrash(ids);
    leaveSelectionIfAll(ids);
  };

  const restoreIds = (ids: string[]) => {
    library.restore(ids);
    notify({ tone: 'success', title: `${formatCount(ids.length, 'élément restauré', 'éléments restaurés')}` });
    leaveSelectionIfAll(ids);
  };

  /** Corbeille du Mac (application) ou suppression de l'affichage (version web), après confirmation. */
  const deletePermanently = async (ids: string[]) => {
    if (isDesktopApp) {
      // Les fichiers affichés maintenant : une autre carte peut être branchée avant la confirmation.
      const files = pick(ids);
      const ok = await confirm({
        title: `Mettre ${formatCount(ids.length, 'élément')} dans la Corbeille du Mac ?`,
        message: 'Les fichiers quittent leur dossier et rejoignent la Corbeille du Mac. Vous pourrez les récupérer depuis le Finder tant que la Corbeille n’est pas vidée.',
        confirmLabel: 'Mettre dans la Corbeille',
        danger: true,
      });
      if (!ok) return false;
      try {
        const { done, problems } = await library.sendToMacTrash(files);
        clearSelection();
        if (done > 0) notify({ tone: 'success', title: `${formatCount(done, 'fichier placé', 'fichiers placés')} dans la Corbeille du Mac` });
        if (problems.length > 0) {
          notify({
            tone: 'error',
            title: `${formatCount(problems.length, 'fichier est resté en place', 'fichiers sont restés en place')}`,
            description: TRASH_PROBLEMS.filter(([problem]) => problems.includes(problem))
              .map(([, reason]) => reason)
              .join(' '),
          });
        }
        return done > 0;
      } catch (error) {
        console.error(error);
        notify({ tone: 'error', title: 'La Corbeille du Mac n’a pas pu être utilisée' });
        return false;
      }
    }
    const ok = await confirm({
      title: `Supprimer définitivement ${formatCount(ids.length, 'élément')} ?`,
      message: 'Ils ne seront plus affichés dans MetaMap, même si vous rouvrez leur dossier. Les fichiers restent sur votre disque, et vous pourrez les réafficher depuis les Réglages.',
      confirmLabel: 'Supprimer définitivement',
      danger: true,
    });
    if (!ok) return false;
    library.hidePermanently(ids);
    clearSelection();
    return true;
  };

  const emptyTrash = async () => {
    if (trashed.length > 0) await deletePermanently(trashed.map((item) => item.id));
  };

  const clearLibrary = async () => {
    const ok = await confirm(
      isDesktopApp
        ? {
            title: 'Retirer tous les dossiers de MetaMap ?',
            message: 'Ils ne seront plus rouverts au lancement. Vos fichiers ne sont pas touchés ; favoris, albums et réglages sont conservés.',
            confirmLabel: 'Tout retirer',
            danger: true,
          }
        : {
            title: 'Décharger toute la bibliothèque ?',
            message: 'Les dossiers chargés seront retirés de MetaMap. Vos fichiers, favoris, albums et réglages sont conservés.',
            confirmLabel: 'Tout décharger',
            danger: true,
          },
    );
    if (ok) {
      library.clearLibrary();
      setView('all');
    }
  };

  /** Tableau des informations (CSV) : enregistré où l'on veut sur Mac, téléchargé dans la version web. */
  const exportInformation = async (ids: string[]) => {
    const chosen = pick(ids);
    if (chosen.length === 0) return;
    const cities = await loadCityIndex().catch(() => null);
    const csv = buildCsv(chosen, { favorites: library.favorites, albums, cities });
    const title = `Informations de ${formatCount(chosen.length, 'élément')} exportées`;
    if (!isDesktopApp) {
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), csvFileName());
      notify({ tone: 'success', title, description: 'Le tableau s’ouvre dans Numbers, Excel ou LibreOffice.' });
      return;
    }
    try {
      const path = await saveTextFile({ title: 'Exporter les informations', fileName: csvFileName(), filterName: 'Tableau CSV', extension: 'csv', contents: csv });
      if (!path) return;
      notify({ tone: 'success', title, action: { label: 'Afficher dans le Finder', onClick: () => void revealInFinder(path) } });
    } catch (error) {
      console.error(error);
      notify({ tone: 'error', title: 'L’export a échoué', description: error instanceof Error ? error.message : String(error) });
    }
  };

  /** Copie dans un dossier choisi (application) ou téléchargement (version web). */
  const downloadIds = async (ids: string[]) => {
    const chosen = pick(ids);
    if (isDesktopApp) {
      try {
        const result = await copyFilesToFolder(chosen.flatMap((item) => (item.file.path ? [item.file.path] : [])));
        if (!result) return;
        const folderName = result.destination.split('/').pop() || result.destination;
        notify({
          tone: result.failed.length > 0 ? 'error' : 'success',
          title: `${formatCount(result.copied, 'fichier copié', 'fichiers copiés')} dans « ${folderName} »`,
          description: result.failed.length > 0 ? `${formatCount(result.failed.length, 'fichier n’a pas pu être copié', 'fichiers n’ont pas pu être copiés')}.` : undefined,
          action: { label: 'Afficher dans le Finder', onClick: () => void revealInFinder(result.destination) },
        });
        leaveSelectionIfAll(ids);
      } catch (error) {
        console.error(error);
        notify({ tone: 'error', title: 'La copie a échoué' });
      }
      return;
    }
    if (chosen.length > MAX_DOWNLOADS) {
      notify({ tone: 'info', title: `Sélectionnez au plus ${MAX_DOWNLOADS} éléments`, description: 'Au-delà, le navigateur bloque les téléchargements multiples.' });
      return;
    }
    void downloadFiles(chosen.map((item) => ({ file: item.file, name: item.name })));
  };

  return {
    createAlbum,
    renameAlbum,
    deleteAlbum,
    addIdsToAlbum,
    removeIdsFromAlbum,
    addIdsToFavorites,
    trashIds,
    restoreIds,
    deletePermanently,
    emptyTrash,
    clearLibrary,
    exportInformation,
    downloadIds,
  };
}

export type ItemActions = ReturnType<typeof useItemActions>;
