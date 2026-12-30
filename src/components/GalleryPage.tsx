import { ChevronLeft, FilterX, FolderOpen, Images, Loader2, MoreHorizontal, Pencil, SearchX, Trash2 } from 'lucide-react';
import type { RefObject } from 'react';
import type { Album, BadgeSettings, CoreViewId, ImportStatus, MediaItem, SortOption, ViewId } from '../types';
import { usePreparationStatus } from '../hooks/useThumbnailPreparation';
import { CLEANUP_LABELS, type BlurLevel, type CleanupGalleryId } from '../lib/cleanup';
import type { Collection } from '../lib/collections';
import { hasFilters, NO_FILTERS, type FilterCounts, type QuickFilters } from '../lib/filters';
import { formatCount } from '../lib/format';
import { readingTitle } from '../lib/importQueue';
import { formatRemaining } from '../lib/readingPace';
import type { ItemGroup } from '../lib/library';
import { TILE_SIZES } from '../lib/settings';
import { cn } from '../lib/utils';
import { isDesktopApp } from '../platform/desktop';
import { EmptyCleanup } from './cleanup/CleanupView';
import { EmptyView, Welcome } from './EmptyStates';
import { FilterChips } from './FilterChips';
import Gallery, { type SelectGesture } from './Gallery';
import { TileSizeControl } from './TileSizeControl';
import { Button } from './ui/Button';
import { Menu, MenuItem } from './ui/Menu';
import { Segmented } from './ui/Segmented';

const BLUR_LEVELS: ReadonlyArray<{ value: BlurLevel; label: string }> = [
  { value: 'strong', label: 'Très floues' },
  { value: 'medium', label: 'Floues' },
  { value: 'slight', label: 'Un peu floues' },
];

const EMPTY_MESSAGES: Partial<Record<CoreViewId, { title: string; text: string }>> = {
  all: { title: 'Aucun élément affiché', text: 'Tous les dossiers sont masqués. Réaffichez-les depuis la page Dossiers.' },
  favorites: { title: 'Aucun favori', text: 'Ouvrez une photo et touchez l’étoile, ou appuyez sur F, pour la retrouver ici.' },
  recent: { title: 'Rien ces 30 derniers jours', text: 'Les photos et vidéos prises au cours du dernier mois apparaissent ici.' },
  screenshots: { title: 'Aucune capture d’écran', text: 'Les fichiers dont le nom contient « Screenshot » ou « Capture d’écran » apparaissent ici.' },
  photos: { title: 'Aucune photo', text: 'Les dossiers chargés ne contiennent que des vidéos.' },
  videos: { title: 'Aucune vidéo', text: 'Les dossiers chargés ne contiennent que des photos.' },
  trash: isDesktopApp
    ? { title: 'La corbeille est vide', text: 'Les éléments mis à la corbeille restent sur le disque tant que vous ne la videz pas ; ils vont alors dans la Corbeille du Mac.' }
    : { title: 'La corbeille est vide', text: 'Les éléments mis à la corbeille sont simplement masqués : vos fichiers ne sont jamais supprimés du disque.' },
};

interface GalleryPageProps {
  areaRef: RefObject<HTMLDivElement | null>;
  hasLibrary: boolean;
  importStatus: ImportStatus | null;
  onAddFolder: () => void;
  view: ViewId;
  currentAlbum: Album | null;
  collection: Collection | null;
  /** Sorte de fichiers à trier (onglet Ménage). */
  cleanup: CleanupGalleryId | null;
  blur: BlurLevel;
  onBlurChange: (blur: BlurLevel) => void;
  onCleanup: () => void;
  /** Éléments de la vue, avant filtres et recherche. */
  viewItems: MediaItem[];
  /** Après les filtres, avant la recherche. */
  filtered: MediaItem[];
  /** Éléments affichés, triés, et leurs groupes. */
  sorted: MediaItem[];
  groups: ItemGroup[];
  trashedCount: number;
  filters: QuickFilters;
  filterCounts: FilterCounts;
  onFiltersChange: (filters: QuickFilters) => void;
  query: string;
  sort: SortOption;
  tileSize: number;
  badges: BadgeSettings;
  favorites: ReadonlySet<string>;
  selection: ReadonlySet<string> | null;
  onOpen: (item: MediaItem) => void;
  onToggleSelect: (item: MediaItem, gesture: SelectGesture) => void;
  onToggleGroup: (items: MediaItem[]) => void;
  onResize: (delta: number) => void;
  onContextMenu: (item: MediaItem, point: { x: number; y: number }) => void;
  onBeginDrag: (item: MediaItem, event: PointerEvent) => void;
  onEmptyTrash: () => void;
  onRenameAlbum: () => void;
  onDeleteAlbum: () => void;
  onExplore: () => void;
}

/** Ce qu'on peut chercher ; pendant l'analyse, ce qu'elle a déjà vu. */
function NoResult() {
  const status = usePreparationStatus()?.analysis;
  if (!isDesktopApp) return 'Essayez un autre mot : un nom de fichier, un dossier, un mois (« juillet 2023 »), un appareil ou un format (« heic »).';
  const partial = status && status.done < status.total;
  return (
    <>
      Essayez un autre mot : ce que montre la photo (« plage »), un texte qu’on y lit, un nom de fichier, un mois (« juillet 2023 ») ou un appareil.
      {partial && ` L’analyse n’a vu que ${status.done.toLocaleString('fr-FR')} fichiers sur ${status.total.toLocaleString('fr-FR')} pour l’instant.`}
    </>
  );
}

/** Page de galerie : filtres, actions de la vue (corbeille, album), taille des vignettes, et la galerie. */
export function GalleryPage({ areaRef, ...props }: GalleryPageProps) {
  const { view, currentAlbum, collection, cleanup, viewItems, sorted, filters } = props;

  if (!props.hasLibrary) {
    const status = props.importStatus;
    return status ? (
      <EmptyView icon={<Loader2 className="animate-spin" />} title={readingTitle(status)}>
        {status.total === 0
          ? 'Recherche des photos et des vidéos du dossier…'
          : `${status.current.toLocaleString('fr-FR')} sur ${status.total.toLocaleString('fr-FR')} fichiers${status.remaining === undefined ? '' : `, encore ${formatRemaining(status.remaining)}`}. Les photos s’affichent au fur et à mesure de la lecture.`}
      </EmptyView>
    ) : (
      <Welcome onAddFolder={props.onAddFolder} />
    );
  }

  const empty = sorted.length === 0;
  const byDate = cleanup === null && (props.sort === 'date-desc' || props.sort === 'date-asc');
  // Frise chronologique : utile dès que la galerie dépasse quelques écrans.
  const showTimeline = !empty && byDate && props.groups.length > 2 && sorted.length > 120;
  const trashActions = view === 'trash' && props.trashedCount > 0;

  return (
    <div ref={areaRef} className={cn('px-4 pt-1 pb-16 select-none sm:px-6', showTimeline && 'sm:pr-[76px]')}>
      <div className="mb-6 flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
        {collection && (
          <Button size="sm" variant="ghost" className="-ml-3" icon={<ChevronLeft className="size-4" />} onClick={props.onExplore}>
            Explorer
          </Button>
        )}
        {cleanup && (
          <Button size="sm" variant="ghost" className="-ml-3" icon={<ChevronLeft className="size-4" />} onClick={props.onCleanup}>
            Ménage
          </Button>
        )}
        {cleanup === 'blurry' && <Segmented label="Flou à partir duquel une photo est proposée" value={props.blur} options={BLUR_LEVELS} onChange={props.onBlurChange} />}
        {viewItems.length > 0 && view !== 'trash' && (
          <FilterChips filters={filters} counts={props.filterCounts} onChange={props.onFiltersChange} hideKind={view === 'photos' || view === 'videos'} hideFavorites={view === 'favorites'} />
        )}
        {trashActions && (
          <>
            <p className="text-sm text-muted">{isDesktopApp ? 'Vider la corbeille met les fichiers dans la Corbeille du Mac.' : 'Les fichiers ne sont jamais supprimés de votre disque.'}</p>
            <Button size="sm" variant="danger-soft" className="ml-auto" icon={<Trash2 className="size-4" />} onClick={props.onEmptyTrash}>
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
                      props.onRenameAlbum();
                    }}
                  >
                    Renommer
                  </MenuItem>
                  <MenuItem
                    icon={<Trash2 />}
                    danger
                    onSelect={() => {
                      close();
                      props.onDeleteAlbum();
                    }}
                  >
                    Supprimer l’album
                  </MenuItem>
                </>
              )}
            </Menu>
          </div>
        )}
        {viewItems.length > 0 && (
          <div className={cn(!currentAlbum && !trashActions && 'ml-auto')}>
            <TileSizeControl value={props.tileSize} onChange={(value) => props.onResize(value - props.tileSize)} />
          </div>
        )}
      </div>

      {cleanup && !empty && <p className="-mt-2 mb-6 max-w-[68ch] leading-relaxed text-muted">{CLEANUP_LABELS[cleanup].about}</p>}

      {empty ? (
        hasFilters(filters) && props.filtered.length === 0 ? (
          <EmptyView
            icon={<FilterX />}
            title="Aucun élément ne correspond aux filtres"
            action={
              <Button variant="primary" onClick={() => props.onFiltersChange(NO_FILTERS)}>
                Effacer les filtres
              </Button>
            }
          >
            Retirez une pastille, ou effacez tous les filtres pour revoir les {formatCount(viewItems.length, 'élément')} de cette vue.
          </EmptyView>
        ) : props.query ? (
          <EmptyView icon={<SearchX />} title="Aucun résultat">
            <NoResult />
          </EmptyView>
        ) : currentAlbum ? (
          <EmptyView icon={<FolderOpen />} title="Cet album est vide">
            Sélectionnez des photos dans la galerie, puis choisissez « Ajouter à un album ».
          </EmptyView>
        ) : cleanup ? (
          <EmptyCleanup id={cleanup} />
        ) : collection ? (
          <EmptyView icon={<Images />} title="Cette collection est vide">
            Ses photos ont été masquées, mises à la corbeille ou retirées de MetaMap.
          </EmptyView>
        ) : (
          <EmptyView icon={<Images />} title={EMPTY_MESSAGES[view as CoreViewId]?.title ?? 'Rien à afficher'}>
            {EMPTY_MESSAGES[view as CoreViewId]?.text}
          </EmptyView>
        )
      ) : (
        <Gallery
          groups={props.groups}
          favorites={props.favorites}
          selection={props.selection}
          badges={props.badges}
          rowHeight={TILE_SIZES[props.tileSize]}
          onOpen={props.onOpen}
          onToggleSelect={props.onToggleSelect}
          onToggleGroup={props.onToggleGroup}
          timeline={showTimeline}
          onResize={props.onResize}
          onContextMenu={props.onContextMenu}
          onBeginDrag={props.onBeginDrag}
        />
      )}
    </div>
  );
}
