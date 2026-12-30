import { Check, CheckCircle2, Circle, ImageOff, MapPinOff, Play, Star } from 'lucide-react';
import { createContext, type KeyboardEvent, memo, type MouseEvent, type ReactNode, type RefObject, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BadgeSettings, MediaItem } from '../types';
import { APP_HEADER_HEIGHT, scrollParent, useScrollPosition } from '../hooks/useGalleryScroll';
import { useInView } from '../hooks/useInView';
import { formatCount, formatDuration } from '../lib/format';
import { blocksBetween, headerAt, headerBlocks, layoutGallery, tileRatio, TITLE_PAD, titleSpans, type GalleryBlock, type HeaderBlock } from '../lib/galleryLayout';
import { FEW_METADATA_THRESHOLD, hasLocation, qualityOf, type ItemGroup } from '../lib/library';
import { perfRecord } from '../lib/perf';
import { getThumbnail, peekThumbnail, type Thumbnail } from '../lib/thumbnails';
import { cn } from '../lib/utils';
import GalleryTimeline from './GalleryTimeline';

export interface SelectGesture {
  shiftKey: boolean;
}

/** Gestes avancés sur les vignettes (clic droit, glisser), fournis sans passer par chaque rangée. */
export interface GalleryActions {
  onContextMenu?: (item: MediaItem, point: { x: number; y: number }) => void;
  /** Glisser une vignette : appelé dès que le pointeur a assez bougé, bouton enfoncé. */
  onBeginDrag?: (item: MediaItem, event: PointerEvent) => void;
}

const GalleryActionsContext = createContext<GalleryActions>({});

/** Au-delà de ce déplacement (px), un appui sur une vignette devient un glisser. */
const DRAG_THRESHOLD = 6;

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

/** Pictogramme posé sur une vignette ; aussi montré en exemple dans les réglages. */
export function Badge({ children, title, struck }: { children: ReactNode; title: string; struck?: boolean }) {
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
  const actions = useContext(GalleryActionsContext);
  const pressRef = useRef<{ x: number; y: number } | null>(null);
  const draggedRef = useRef(false);

  const activate = (event: MouseEvent | KeyboardEvent) => {
    if (selecting || event.metaKey || event.ctrlKey) onToggleSelect(item, { shiftKey: event.shiftKey });
    else onOpen(item);
  };

  const openMenuAt = (point: { x: number; y: number }) => actions.onContextMenu?.(item, point);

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
      data-id={item.id}
      onClick={(event) => {
        // Le relâchement d'un glisser n'ouvre pas la photo.
        if (draggedRef.current) {
          draggedRef.current = false;
          return;
        }
        activate(event);
      }}
      onContextMenu={(event) => {
        if (!actions.onContextMenu) return;
        event.preventDefault();
        openMenuAt({ x: event.clientX, y: event.clientY });
      }}
      onPointerDown={(event) => {
        draggedRef.current = false;
        pressRef.current = null;
        if (event.button !== 0 || event.pointerType !== 'mouse' || !actions.onBeginDrag) return;
        if ((event.target as HTMLElement).closest('button')) return;
        pressRef.current = { x: event.clientX, y: event.clientY };
      }}
      onPointerMove={(event) => {
        const press = pressRef.current;
        if (!press) return;
        if ((event.buttons & 1) === 0) {
          pressRef.current = null;
          return;
        }
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_THRESHOLD) return;
        pressRef.current = null;
        draggedRef.current = true;
        actions.onBeginDrag?.(item, event.nativeEvent);
      }}
      onPointerUp={() => {
        pressRef.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activate(event);
        } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          // Menu contextuel au clavier, sous la vignette.
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          openMenuAt({ x: rect.left + 12, y: rect.top + Math.min(rect.height, 48) });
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

      <div
        className={cn(
          'pointer-events-none absolute top-1.5 right-1.5 flex max-w-[70%] flex-wrap justify-end gap-1 transition-opacity',
          !badges.always && 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100',
        )}
      >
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
  /** Sélection (ou désélection) d'un groupe entier, par exemple un mois. Sans elle, pas de bouton sur les titres. */
  onToggleGroup?: (items: MediaItem[]) => void;
  /** Frise chronologique à droite, pour sauter d'un mois ou d'une année à l'autre. */
  timeline?: boolean;
  /** Pincement du pavé tactile : +1 pour agrandir les vignettes, -1 pour les réduire. */
  onResize?: (delta: 1 | -1) => void;
  /** Clic droit sur une vignette. */
  onContextMenu?: GalleryActions['onContextMenu'];
  /** Glisser une vignette (vers un album, les favoris, la corbeille…). */
  onBeginDrag?: GalleryActions['onBeginDrag'];
  /** Hauteur où s'arrête la bande du mois : sous l'en-tête de l'application, ou en haut du panneau qui défile. */
  stickyTop?: number;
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

interface GroupTitleProps {
  block: HeaderBlock;
  selection: ReadonlySet<string> | null;
  onToggleGroup?: (items: MediaItem[]) => void;
}

/** « Tout sélectionner » d'un groupe : visible au survol du titre, et toujours pendant une sélection. */
function GroupSelect({ block, selection, onToggleGroup }: GroupTitleProps) {
  if (!onToggleGroup) return null;
  const chosen = selection ? block.items.reduce((count, item) => count + (selection.has(item.id) ? 1 : 0), 0) : 0;
  const all = chosen > 0 && chosen === block.items.length;
  return (
    <button
      type="button"
      onClick={() => onToggleGroup(block.items)}
      aria-pressed={all}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-sm text-muted transition-opacity hover:bg-surface-2 hover:text-ink focus-visible:opacity-100',
        selection ? 'opacity-100' : 'opacity-0 group-hover/title:opacity-100',
      )}
    >
      {all ? <CheckCircle2 className="size-4 text-accent" /> : <Circle className="size-4" />}
      {all ? 'Tout désélectionner' : chosen > 0 ? `Tout sélectionner (${chosen} sur ${block.items.length})` : 'Tout sélectionner'}
    </button>
  );
}

/**
 * Titre d'un groupe, dans une bande qui reste en haut pendant le défilement jusqu'à ce que le titre
 * suivant la pousse. Le navigateur la place lui-même (`sticky`, dans un cadre de la hauteur du
 * groupe) : elle ne saute pas et ne recouvre jamais le titre suivant.
 */
function GroupTitle({ block, span, stuck, stickyTop, selection, onToggleGroup }: GroupTitleProps & { span: number; stuck: boolean; stickyTop: number }) {
  return (
    <div className="pointer-events-none absolute inset-x-0" style={{ top: block.top - TITLE_PAD, height: span }}>
      <div
        data-group-title={stuck ? 'stuck' : ''}
        className={cn(
          'group/title pointer-events-auto sticky z-20 -mx-4 flex items-center gap-3 px-4 sm:-mx-6 sm:px-6',
          stuck && 'border-b border-line bg-paper/92 backdrop-blur-md',
        )}
        style={{ top: stickyTop, height: block.height + 2 * TITLE_PAD }}
      >
        <h2 className="font-display text-[22px] leading-tight font-semibold tracking-tight text-ink">{block.label}</h2>
        <span className="text-sm text-muted tabular-nums">{formatCount(block.count, 'élément')}</span>
        <GroupSelect block={block} selection={selection} onToggleGroup={onToggleGroup} />
      </div>
    </div>
  );
}

/** Indice du titre retenu en haut de la galerie, ou -1 tant qu'il est à sa place. */
function useStuckTitle(rootRef: RefObject<HTMLDivElement | null>, headers: HeaderBlock[]): number {
  const [stuck, setStuck] = useState(-1);
  useScrollPosition(rootRef, (position) => setStuck(headerAt(headers, position + TITLE_PAD - 1)), headers);
  return stuck;
}

/**
 * Pincement du pavé tactile pour changer la taille des vignettes : évènements « gesture » de Safari
 * (et de l'application Mac), molette avec Ctrl ailleurs.
 */
function usePinchResize(onResize: ((delta: 1 | -1) => void) | undefined) {
  const callback = useRef(onResize);
  useLayoutEffect(() => {
    callback.current = onResize;
  });
  const enabled = onResize !== undefined;

  useEffect(() => {
    if (!enabled) return;
    let wheel = 0;
    let lastStep = 0;
    let baseScale = 1;
    const step = (delta: 1 | -1) => {
      const now = performance.now();
      if (now - lastStep < 220) return false;
      lastStep = now;
      callback.current?.(delta);
      return true;
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      wheel += event.deltaY;
      if (Math.abs(wheel) > 40 && step(wheel < 0 ? 1 : -1)) wheel = 0;
    };
    type GestureEvent = Event & { scale: number };
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      baseScale = 1;
    };
    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const scale = (event as GestureEvent).scale;
      if (scale / baseScale > 1.3 && step(1)) baseScale = scale;
      else if (scale / baseScale < 0.77 && step(-1)) baseScale = scale;
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('gesturestart', onGestureStart);
    window.addEventListener('gesturechange', onGestureChange);
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('gesturestart', onGestureStart);
      window.removeEventListener('gesturechange', onGestureChange);
    };
  }, [enabled]);
}

/** Marge mise en page au-dessus et au-dessous de l'écran, pour ne jamais voir une rangée se construire. */
const OVERSCAN = 1000;
/** Pas de mise à jour de la zone visible : la grille ne se redessine pas à chaque pixel de défilement. */
const VIEW_STEP = 250;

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
export default function Gallery({
  groups,
  favorites,
  selection,
  badges,
  rowHeight: preferredHeight = 190,
  onOpen,
  onToggleSelect,
  onToggleGroup,
  timeline = false,
  onResize,
  onContextMenu,
  onBeginDrag,
  stickyTop = APP_HEADER_HEIGHT,
}: GalleryProps) {
  const compact = useCompactRows();
  // Sur un téléphone, les vignettes gardent la même progression, en plus petit.
  const rowHeight = compact ? Math.round(preferredHeight * 0.62) : preferredHeight;
  const rootRef = useRef<HTMLDivElement>(null);
  const view = useGalleryView(rootRef);
  const layout = useMemo(() => layoutGallery(groups, view.width, rowHeight), [groups, view.width, rowHeight]);
  const headers = useMemo(() => headerBlocks(layout), [layout]);
  const spans = useMemo(() => titleSpans(layout), [layout]);
  const stuck = useStuckTitle(rootRef, headers);
  const [start, end] = blocksBetween(layout, view.top - OVERSCAN, view.bottom + OVERSCAN);
  const blocks = layout.blocks.slice(start, end);
  // Le titre du groupe en cours reste dans la page, même quand ses rangées ont défilé bien plus loin.
  const lead = headers[headerAt(headers, view.top - OVERSCAN)];
  if (lead && !blocks.includes(lead)) blocks.unshift(lead);
  useRenderTiming(groups);
  usePinchResize(onResize);
  const actions = useMemo(() => ({ onContextMenu, onBeginDrag }), [onContextMenu, onBeginDrag]);

  return (
    <GalleryActionsContext.Provider value={actions}>
      <div ref={rootRef} className="relative select-none" style={{ height: layout.height }}>
        {timeline && !compact && <GalleryTimeline rootRef={rootRef} layout={layout} />}
        {blocks.map((block) => {
          if (block.kind === 'header') {
            const index = headers.indexOf(block);
            return <GroupTitle key={block.key} block={block} span={spans[index]} stuck={index === stuck} stickyTop={stickyTop} selection={selection} onToggleGroup={onToggleGroup} />;
          }
          return (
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
          );
        })}
      </div>
    </GalleryActionsContext.Provider>
  );
}
