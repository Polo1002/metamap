import {
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Copy,
  Download,
  FileSpreadsheet,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  MapPinPlus,
  Maximize2,
  Plus,
  RotateCcw,
  Star,
  StarOff,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import type { Album, MediaItem } from '../types';
import { formatCount } from '../lib/format';
import { isDesktopApp } from '../platform/desktop';
import { ContextMenu } from './ui/ContextMenu';
import { MenuItem, MenuLabel, MenuSeparator } from './ui/Menu';

export interface ContextTarget {
  x: number;
  y: number;
  /** Élément sous le pointeur. */
  item: MediaItem;
  /** Éléments concernés : toute la sélection si l'élément en fait partie, sinon lui seul. */
  ids: string[];
}

interface ItemContextMenuProps {
  target: ContextTarget;
  selected: boolean;
  allFavorites: boolean;
  albums: Album[];
  currentAlbum: Album | null;
  inTrash: boolean;
  onClose: () => void;
  onOpen: (item: MediaItem) => void;
  onToggleSelect: (item: MediaItem) => void;
  onFavorite: (ids: string[], value: boolean) => void;
  onAddToAlbum: (albumId: string, ids: string[]) => void;
  onAddToNewAlbum: (ids: string[]) => void;
  onRemoveFromAlbum: (ids: string[]) => void;
  onSetPlace: (ids: string[]) => void;
  onReveal: (item: MediaItem) => void;
  onCopy: (ids: string[]) => void;
  onExport: (ids: string[]) => void;
  onTrash: (ids: string[]) => void;
  onRestore: (ids: string[]) => void;
  onDeletePermanently: (ids: string[]) => void;
}

/** Menu du clic droit sur une vignette : les actions de la barre de sélection, à portée du pointeur. */
export function ItemContextMenu(props: ItemContextMenuProps) {
  const { target, onClose } = props;
  const [page, setPage] = useState<'main' | 'albums'>('main');
  const { item, ids } = target;
  const several = ids.length > 1;
  const run = (action: () => void) => () => {
    onClose();
    action();
  };

  const label = several ? formatCount(ids.length, 'élément sélectionné', 'éléments sélectionnés') : item.name;

  if (page === 'albums') {
    return (
      <ContextMenu x={target.x} y={target.y} label="Ajouter à un album" page="albums" onClose={onClose}>
        <MenuItem icon={<ChevronLeft />} onSelect={() => setPage('main')}>
          Ajouter à un album
        </MenuItem>
        <MenuSeparator />
        {props.albums
          .filter((album) => album.id !== props.currentAlbum?.id)
          .map((album) => (
            <MenuItem key={album.id} icon={<FolderOpen />} onSelect={run(() => props.onAddToAlbum(album.id, ids))}>
              {album.name}
            </MenuItem>
          ))}
        <MenuItem icon={<Plus />} onSelect={run(() => props.onAddToNewAlbum(ids))}>
          Nouvel album…
        </MenuItem>
      </ContextMenu>
    );
  }

  return (
    <ContextMenu x={target.x} y={target.y} label={label} page="main" onClose={onClose}>
      <MenuLabel>
        <span className="block max-w-64 truncate">{label}</span>
      </MenuLabel>
      {!several && (
        <MenuItem icon={<Maximize2 />} onSelect={run(() => props.onOpen(item))}>
          Ouvrir
        </MenuItem>
      )}
      {!several && (
        <MenuItem icon={<CircleCheck />} onSelect={run(() => props.onToggleSelect(item))}>
          {props.selected ? 'Désélectionner' : 'Sélectionner'}
        </MenuItem>
      )}

      {!props.inTrash && (
        <>
          <MenuSeparator />
          <MenuItem icon={props.allFavorites ? <StarOff /> : <Star />} onSelect={run(() => props.onFavorite(ids, !props.allFavorites))}>
            {props.allFavorites ? 'Retirer des favoris' : 'Ajouter aux favoris'}
          </MenuItem>
          <MenuItem icon={<FolderPlus />} trailing={<ChevronRight />} onSelect={() => setPage('albums')}>
            Ajouter à un album
          </MenuItem>
          {props.currentAlbum && (
            <MenuItem icon={<FolderMinus />} onSelect={run(() => props.onRemoveFromAlbum(ids))}>
              Retirer de l’album
            </MenuItem>
          )}
          <MenuItem icon={<MapPinPlus />} onSelect={run(() => props.onSetPlace(ids))}>
            {item.lat !== undefined && !several ? 'Modifier le lieu…' : 'Définir le lieu…'}
          </MenuItem>
        </>
      )}

      <MenuSeparator />
      {isDesktopApp && !several && (
        <MenuItem icon={<FolderSearch />} onSelect={run(() => props.onReveal(item))}>
          Afficher dans le Finder
        </MenuItem>
      )}
      <MenuItem icon={isDesktopApp ? <Copy /> : <Download />} onSelect={run(() => props.onCopy(ids))}>
        {isDesktopApp ? 'Copier dans un dossier…' : 'Télécharger'}
      </MenuItem>
      <MenuItem icon={<FileSpreadsheet />} onSelect={run(() => props.onExport(ids))}>
        Exporter les informations (CSV)…
      </MenuItem>

      <MenuSeparator />
      {props.inTrash ? (
        <>
          <MenuItem icon={<RotateCcw />} onSelect={run(() => props.onRestore(ids))}>
            Restaurer
          </MenuItem>
          <MenuItem icon={<Trash2 />} danger onSelect={run(() => props.onDeletePermanently(ids))}>
            {isDesktopApp ? 'Mettre dans la Corbeille du Mac…' : 'Supprimer définitivement…'}
          </MenuItem>
        </>
      ) : (
        <MenuItem icon={<Trash2 />} danger onSelect={run(() => props.onTrash(ids))}>
          Mettre à la corbeille
        </MenuItem>
      )}
    </ContextMenu>
  );
}
