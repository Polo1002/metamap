import { Check, ImageOff, MapPinOff, Play, Star } from 'lucide-react';
import { memo, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { BadgeSettings, MediaItem } from '../types';
import { useInView } from '../hooks/useInView';
import { formatCount, formatDuration } from '../lib/format';
import { FEW_METADATA_THRESHOLD, hasLocation, qualityOf, type ItemGroup } from '../lib/library';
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

function useThumbnail(item: MediaItem, visible: boolean) {
  const [state, setState] = useState<{ key: MediaItem; thumbnail: Thumbnail | null; failed: boolean } | null>(null);

  useEffect(() => {
    if (!visible || peekThumbnail(item)) return;
    let cancelled = false;
    getThumbnail(item).then((thumbnail) => {
      if (!cancelled) setState({ key: item, thumbnail, failed: !thumbnail });
    });
    return () => {
      cancelled = true;
    };
  }, [item, visible]);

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
  const { thumbnail, failed } = useThumbnail(item, visible);
  const [loaded, setLoaded] = useState<string | null>(null);

  const knownRatio = item.width > 0 && item.height > 0 ? item.width / item.height : null;
  const ratio = Math.min(Math.max(knownRatio ?? (thumbnail ? thumbnail.width / thumbnail.height : 4 / 3), 0.4), 3.2);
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

export default function Gallery({ groups, favorites, selection, badges, rowHeight: preferredHeight = 190, onOpen, onToggleSelect }: GalleryProps) {
  const selecting = selection !== null;
  const compact = useCompactRows();
  const rowHeight = compact ? Math.min(preferredHeight, 124) : preferredHeight;
  return (
    <div className="flex flex-col gap-8">
      {groups.map((group) => (
        <section key={group.key} className="gallery-group" aria-label={group.label ?? undefined}>
          {group.label && (
            <header className="mb-3 flex items-baseline gap-3">
              <h2 className="font-display text-[22px] leading-tight font-semibold tracking-tight text-ink">{group.label}</h2>
              <span className="text-sm text-muted">{formatCount(group.items.length, 'élément')}</span>
            </header>
          )}
          <div className="flex flex-wrap gap-1">
            {group.items.map((item) => (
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
            <div aria-hidden style={{ flexGrow: 1e9, flexBasis: 0, height: 0 }} />
          </div>
        </section>
      ))}
    </div>
  );
}
