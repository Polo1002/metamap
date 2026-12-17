import { Check, ImageOff, MapPinOff, Play, Star } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { BadgeSettings, MediaItem } from '../types';
import { useInView } from '../hooks/useInView';
import { formatCount, formatDuration } from '../lib/format';
import { blocksBetween, layoutGallery, tileRatio, type GalleryBlock } from '../lib/galleryLayout';
import { FEW_METADATA_THRESHOLD, hasLocation, qualityOf, type ItemGroup } from '../lib/library';
import { perfRecord } from '../lib/perf';
import { getThumbnail, peekThumbnail, type Thumbnail } from '../lib/thumbnails';
import { cn } from '../lib/utils';

export interface SelectGesture {
  shiftKey: boolean;
}

interface TileProps {
  item: MediaItem;
  favorite: boolean;
  selecting: boolean;
  selected: boolean;
  badges: BadgeSettings;
  rowHeight: number;
  onOpen: (item: MediaItem) => void;
  onToggleSelect: (item: MediaItem, gesture: SelectGesture) => void;
}

/** Distance (px) entre un élément et l'écran : 0 s'il est visible. Sert à servir d'abord les vignettes à l'écran. */
function distanceToScreen(element: Element | null): number {
  if (!element?.isConnected) return Number.POSITIVE_INFINITY;
  const rect = element.getBoundingClientRect();
  if (rect.bottom < 0) return -rect.bottom;
  if (rect.top > window.innerHeight) return rect.top - window.innerHeight;
  return 0;
}

/**
 * Miniature d'une vignette proche de l'écran. Une vignette qui s'éloigne (défilement rapide) retire
 * sa demande si elle n'a pas encore commencé : la file ne garde que ce qu'on va voir.
 */
function useThumbnail(item: MediaItem, visible: boolean, priority: () => number) {
  const [state, setState] = useState<{ key: MediaItem; thumbnail: Thumbnail | null; failed: boolean } | null>(null);

  useEffect(() => {
    if (!visible || peekThumbnail(item)) return;
    const controller = new AbortController();
    getThumbnail(item, { signal: controller.signal, priority }).then((thumbnail) => {
      if (!controller.signal.aborted) setState({ key: item, thumbnail, failed: !thumbnail });
    });
    return () => controller.abort();
  }, [item, visible, priority]);

  const cached = visible ? peekThumbnail(item) : undefined;
  if (cached) return { thumbnail: cached, failed: false };
  if (state?.key === item) return { thumbnail: visible ? state.thumbnail : null, failed: state.failed };
  return { thumbnail: null, failed: false };
}

function Badge({ children, title, struck }: { children: ReactNode; title: string; struck?: boolean }) {
  return (
    <span
      title={title}
      aria-label={title}
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] bg-black/55 px-1 text-[11px] leading-none font-semibold text-white backdrop-blur-sm [&_svg]:size-3',
        struck && 'line-through decoration-[1.5px]',
      )}
    >
      {children}
    </span>
  );
}

export function MediaBadges({ item, badges }: { item: MediaItem; badges: BadgeSettings }) {
  const quality = qualityOf(item);
  const showQuality = badges.quality && (quality === '8k' || quality === 'below-4k');
  const fewMetadata = badges.metadata && item.metadataCount < FEW_METADATA_THRESHOLD;
  const noLocation = badges.location && !hasLocation(item);
  if (!showQuality && !fewMetadata && !noLocation) return null;

  return (
    <>
      {showQuality && quality === '8k' && <Badge title="Résolution 8K">8K</Badge>}
      {showQuality && quality === 'below-4k' && (
        <Badge title="Résolution inférieure à la 4K" struck>
          4K
        </Badge>
      )}
      {fewMetadata && (
        <Badge title={`Peu de métadonnées (${item.metadataCount})`} struck>
          M
        </Badge>
      )}
      {noLocation && (
        <Badge title="Pas de coordonnées GPS">
          <MapPinOff />
        </Badge>
      )}
    </>
  );
}

const Tile = memo(function Tile({ item, favorite, selecting, selected, badges, rowHeight, onOpen, onToggleSelect }: TileProps) {
  const ref = useRef<HTMLDivElement>(null);
  const visible = useInView(ref);
  const priority = useCallback(() => distanceToScreen(ref.current), []);
  const { thumbnail, failed } = useThumbnail(item, visible, priority);
  const [loaded, setLoaded] = useState<string | null>(null);

  const ratio = tileRatio(item, thumbnail);
  const basis = ratio * rowHeight;

  const activate = (event: MouseEvent | KeyboardEvent) => {
    if (selecting || event.metaKey || event.ctrlKey) onToggleSelect(item, { shiftKey: event.shiftKey });
    else onOpen(item);
  };

  const label = `${item.kind === 'video' ? 'Vidéo' : 'Photo'} ${item.name}`;

  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={selecting ? selected : undefined}
      // État de la miniature, lu par le parcours de mesure (src/bench).
      data-thumb={failed ? 'failed' : thumbnail && loaded === thumbnail.url ? 'ready' : 'pending'}
      onClick={activate}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activate(event);
        }
      }}
      className="group relative overflow-hidden bg-tile outline-offset-2 select-none"
      style={{ flexGrow: basis, flexBasis: basis, height: rowHeight, maxWidth: ratio >= 1 ? '100%' : '50%' }}
    >
      <div className={cn('absolute inset-0 transition-transform duration-150', selected && 'scale-[0.9] rounded-md')}>
        {thumbnail && (
          <img
            src={thumbnail.url}
            alt=""
            draggable={false}
            onLoad={() => setLoaded(thumbnail.url)}
            className={cn(
              'size-full object-cover transition-opacity duration-300',
              loaded === thumbnail.url ? 'opacity-100' : 'opacity-0',
              selected && 'rounded-md',
            )}
          />
        )}
        {failed && (
          <div className="flex size-full flex-col items-center justify-center gap-1.5 px-2 text-center text-faint">
            <ImageOff className="size-5" />
            <span className="max-w-full truncate text-xs">{item.ext.toUpperCase() || item.name}</span>
          </div>
        )}
      </div>

      {/* Voile au survol pour garder les pictogrammes lisibles sur une photo claire. */}
      <div
        className={cn(
          'pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-black/35 to-transparent opacity-0 transition-opacity group-hover:opacity-100',
          selecting && 'opacity-100',
        )}
      />

      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        onClick={(event) => {
          event.stopPropagation();
          onToggleSelect(item, { shiftKey: event.shiftKey });
        }}
        className={cn(
          'absolute top-1.5 left-1.5 flex size-6 items-center justify-center rounded-full border-2 transition-opacity',
          selected ? 'border-accent bg-accent text-on-accent opacity-100' : 'border-white/90 bg-black/10 text-transparent hover:text-white/90',
          selecting || selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
        )}
      >
        <Check className="size-3.5" strokeWidth={3} />
      </button>

      <div className="pointer-events-none absolute top-1.5 right-1.5 flex max-w-[70%] flex-wrap justify-end gap-1">
        <MediaBadges item={item} badges={badges} />
      </div>

      {favorite && (
        <Star aria-label="Favori" className="pointer-events-none absolute bottom-1.5 left-1.5 size-4 fill-white text-white drop-shadow-[0_1px_2px_rgb(0_0_0/0.6)]" />
      )}

      {item.kind === 'video' && (
        <span className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex items-center gap-1 rounded-full bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold text-white">
          <Play className="size-2.5 fill-current" />
          {item.duration ? formatDuration(item.duration) : 'Vidéo'}
        </span>
      )}
    </div>
  );
});

interface GalleryProps {
  groups: ItemGroup[];
  favorites: ReadonlySet<string>;
  selection: ReadonlySet<string> | null;
  badges: BadgeSettings;
  rowHeight?: number;
  onOpen: (item: MediaItem) => void;
  onToggleSelect: (item: MediaItem, gesture: SelectGesture) => void;
}

function useCompactRows() {
  const query = '(max-width: 640px)';
  const [compact, setCompact] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = () => setCompact(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return compact;
}

/**
 * Journal de mesures : durée d'un rendu lent de la grille (React), puis jusqu'à l'image suivante
 * (mise en page et dessin par le navigateur).
 */
function useRenderTiming(groups: ItemGroup[]) {
  // eslint-disable-next-line react-hooks/purity -- chronomètre du rendu, sans effet sur l'affichage
  const started = performance.now();
  useLayoutEffect(() => {
    const committed = performance.now();
    if (committed - started < 50) return;
    const tiles = groups.reduce((sum, group) => sum + group.items.length, 0);
    requestAnimationFrame(() => {
      perfRecord('gallery:render', { tiles, renderMs: Math.round(committed - started), layoutMs: Math.round(performance.now() - committed) });
    });
  });
}

type RowBlock = Extract<GalleryBlock, { kind: 'row' }>;
type HeaderBlock = Extract<GalleryBlock, { kind: 'header' }>;

interface RowProps {
  block: RowBlock;
  favorites: ReadonlySet<string>;
  selection: ReadonlySet<string> | null;
  badges: BadgeSettings;
  rowHeight: number;
  onOpen: (item: MediaItem) => void;
  onToggleSelect: (item: MediaItem, gesture: SelectGesture) => void;
}

const Row = memo(function Row({ block, favorites, selection, badges, rowHeight, onOpen, onToggleSelect }: RowProps) {
  const selecting = selection !== null;
  return (
    <div className="absolute inset-x-0 flex gap-1" style={{ top: block.top, height: block.height }}>
      {block.items.map((item) => (
        <Tile
          key={item.id}
          item={item}
          favorite={favorites.has(item.id)}
          selecting={selecting}
          selected={selection?.has(item.id) ?? false}
          badges={badges}
          rowHeight={rowHeight}
          onOpen={onOpen}
          onToggleSelect={onToggleSelect}
        />
      ))}
      {/* Absorbe l'espace libre de la dernière rangée pour que ses vignettes ne soient pas étirées. */}
      {block.last && <div aria-hidden style={{ flexGrow: 1e9, flexBasis: 0, height: 0 }} />}
    </div>
  );
});

function GroupHeader({ block }: { block: HeaderBlock }) {
  return (
    <div className="absolute inset-x-0 flex items-baseline gap-3" style={{ top: block.top, height: block.height }}>
      <h2 className="font-display text-[22px] leading-tight font-semibold tracking-tight text-ink">{block.label}</h2>
      <span className="text-sm text-muted">{formatCount(block.count, 'élément')}</span>
    </div>
  );
}

/** Marge mise en page au-dessus et au-dessous de l'écran, pour ne jamais voir une rangée se construire. */
const OVERSCAN = 1000;
/** Pas de mise à jour de la zone visible : la grille ne se redessine pas à chaque pixel de défilement. */
const VIEW_STEP = 250;

/** Premier ancêtre qui fait défiler son contenu (le panneau de la carte), sinon la fenêtre (null). */
function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}

interface View {
  width: number;
  /** Partie visible, en pixels depuis le haut de la galerie, arrondie à VIEW_STEP. */
  top: number;
  bottom: number;
}

/** Largeur de la galerie et partie actuellement visible, suivies au défilement et au redimensionnement. */
function useGalleryView(ref: RefObject<HTMLDivElement | null>): View {
  const [view, setView] = useState<View>({ width: 0, top: 0, bottom: 0 });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const scroller = scrollParent(element);
    const target: HTMLElement | Window = scroller ?? window;

    const measure = () => {
      const rect = element.getBoundingClientRect();
      const frame = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
      const next: View = {
        width: rect.width,
        top: Math.floor((frame.top - rect.top) / VIEW_STEP) * VIEW_STEP,
        bottom: Math.ceil((frame.bottom - rect.top) / VIEW_STEP) * VIEW_STEP,
      };
      setView((current) => (current.width === next.width && current.top === next.top && current.bottom === next.bottom ? current : next));
    };

    // Le premier appel arrive aussitôt l'observation commencée, avant que la grille ne soit dessinée.
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    if (scroller) resize.observe(scroller);
    target.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      resize.disconnect();
      target.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [ref]);

  return view;
}

/**
 * Grille de vignettes en rangées justifiées. Les positions de toutes les rangées sont calculées
 * d'avance ; seules celles qui sont à l'écran ou proches de lui existent dans la page, ce qui garde
 * le défilement, le tri et la recherche rapides même avec des dizaines de milliers de photos.
 */
export default function Gallery({ groups, favorites, selection, badges, rowHeight: preferredHeight = 190, onOpen, onToggleSelect }: GalleryProps) {
  const compact = useCompactRows();
  const rowHeight = compact ? Math.min(preferredHeight, 124) : preferredHeight;
  const rootRef = useRef<HTMLDivElement>(null);
  const view = useGalleryView(rootRef);
  const layout = useMemo(() => layoutGallery(groups, view.width, rowHeight), [groups, view.width, rowHeight]);
  const [start, end] = blocksBetween(layout, view.top - OVERSCAN, view.bottom + OVERSCAN);
  useRenderTiming(groups);

  return (
    <div ref={rootRef} className="relative" style={{ height: layout.height }}>
      {layout.blocks.slice(start, end).map((block) =>
        block.kind === 'header' ? (
          <GroupHeader key={block.key} block={block} />
        ) : (
          <Row
            key={block.key}
            block={block}
            favorites={favorites}
            selection={selection}
            badges={badges}
            rowHeight={rowHeight}
            onOpen={onOpen}
            onToggleSelect={onToggleSelect}
          />
        ),
      )}
    </div>
  );
}
