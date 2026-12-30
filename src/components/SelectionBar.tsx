import { BookmarkCheck, Copy, Download, EyeOff, FileSpreadsheet, FolderMinus, FolderPlus, Plus, RotateCcw, Star, StarOff, Trash2, X } from 'lucide-react';
import type { Album } from '../types';
import { formatCount } from '../lib/format';
import { isDesktopApp } from '../platform/desktop';
import { Button, IconButton } from './ui/Button';
import { Menu, MenuItem, MenuLabel, MenuSeparator } from './ui/Menu';

interface SelectionBarProps {
  count: number;
  total: number;
  inTrash: boolean;
  currentAlbum: Album | null;
  albums: Album[];
  allFavorites: boolean;
  onClear: () => void;
  onSelectAll: () => void;
  onFavorite: (value: boolean) => void;
  onAddToAlbum: (albumId: string) => void;
  onAddToNewAlbum: () => void;
  onRemoveFromAlbum: () => void;
  onDownload: () => void;
  onExport: () => void;
  onTrash: () => void;
  /** Onglet Ménage : ne plus proposer ces éléments. */
  onKeep?: () => void;
  onRestore: () => void;
  onDeletePermanently: () => void;
}

export default function SelectionBar(props: SelectionBarProps) {
  const none = props.count === 0;
  const all = props.count === props.total && props.total > 0;

  return (
    <div className="flex h-16 items-center gap-2 px-3 sm:px-5" role="toolbar" aria-label="Actions sur la sélection">
      <IconButton label="Quitter la sélection (Échap)" onClick={props.onClear}>
        <X />
      </IconButton>
      <p className="font-display text-xl font-semibold tracking-tight whitespace-nowrap tabular-nums">
        {none ? 'Sélectionnez des éléments' : formatCount(props.count, 'sélectionné', 'sélectionnés')}
      </p>
      <Button size="sm" variant="ghost" className="max-md:hidden" onClick={all ? props.onClear : props.onSelectAll}>
        {all ? 'Tout désélectionner' : 'Tout sélectionner'}
      </Button>

      <div className="ml-auto flex items-center gap-1">
        {props.inTrash ? (
          <>
            <Button size="sm" icon={<RotateCcw className="size-4" />} disabled={none} onClick={props.onRestore}>
              Restaurer
            </Button>
            <Button
              size="sm"
              variant="danger-soft"
              icon={isDesktopApp ? <Trash2 className="size-4" /> : <EyeOff className="size-4" />}
              disabled={none}
              onClick={props.onDeletePermanently}
            >
              {isDesktopApp ? 'Mettre dans la Corbeille du Mac' : 'Supprimer définitivement'}
            </Button>
          </>
        ) : (
          <>
            <IconButton
              label={props.allFavorites ? 'Retirer des favoris' : 'Ajouter aux favoris'}
              disabled={none}
              onClick={() => props.onFavorite(!props.allFavorites)}
            >
              {props.allFavorites ? <StarOff /> : <Star />}
            </IconButton>

            <Menu
              trigger={({ open, toggle }) => (
                <IconButton label="Ajouter à un album" active={open} disabled={none} onClick={toggle}>
                  <FolderPlus />
                </IconButton>
              )}
            >
              {(close) => (
                <>
                  <MenuLabel>Ajouter à un album</MenuLabel>
                  <div className="scrollbar-thin max-h-64 overflow-y-auto">
                    {props.albums
                      .filter((album) => album.id !== props.currentAlbum?.id)
                      .map((album) => (
                        <MenuItem
                          key={album.id}
                          onSelect={() => {
                            close();
                            props.onAddToAlbum(album.id);
                          }}
                        >
                          {album.name}
                        </MenuItem>
                      ))}
                  </div>
                  {props.albums.length > 0 && <MenuSeparator />}
                  <MenuItem
                    icon={<Plus />}
                    onSelect={() => {
                      close();
                      props.onAddToNewAlbum();
                    }}
                  >
                    Nouvel album…
                  </MenuItem>
                </>
              )}
            </Menu>

            {props.currentAlbum && (
              <IconButton label={`Retirer de « ${props.currentAlbum.name} »`} disabled={none} onClick={props.onRemoveFromAlbum}>
                <FolderMinus />
              </IconButton>
            )}

            <IconButton label={isDesktopApp ? 'Copier dans un dossier…' : 'Télécharger'} disabled={none} onClick={props.onDownload}>
              {isDesktopApp ? <Copy /> : <Download />}
            </IconButton>
            <IconButton label="Exporter les informations (CSV)…" disabled={none} onClick={props.onExport}>
              <FileSpreadsheet />
            </IconButton>

            {props.onKeep && (
              <Button size="sm" className="ml-1" icon={<BookmarkCheck className="size-4" />} disabled={none} title="Garder : ne plus les proposer dans Ménage" onClick={props.onKeep}>
                Garder
              </Button>
            )}
            <Button size="sm" variant="danger-soft" className="ml-1" icon={<Trash2 className="size-4" />} disabled={none} onClick={props.onTrash}>
              <span className="max-sm:hidden">Corbeille</span>
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
