import { Play } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { useThumbnailUrl } from '../../hooks/useThumbnailUrl';
import type { MediaItem } from '../../types';
import { cn } from '../../lib/utils';

/** Côté d'une vignette de la bande, et écart entre deux vignettes. */
const SIZE = 52;
const GAP = 6;
const STEP = SIZE + GAP;

const StripThumb = memo(function StripThumb({
  item,
  offset,
  current,
  onSelect,
}: {
  item: MediaItem;
  offset: number;
  current: boolean;
  onSelect: () => void;
}) {
  // Les voisines immédiates d'abord ; une vignette qui sort de la bande abandonne sa demande.
  const url = useThumbnailUrl(item, Math.abs(offset));
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={item.name}
      aria-current={current ? 'true' : undefined}
      onClick={onSelect}
      className={cn(
        'absolute top-1/2 overflow-hidden rounded-md bg-white/10 transition-[left,opacity,transform] duration-200 ease-out',
        current ? 'z-10 scale-110 opacity-100 ring-2 ring-white' : 'opacity-55 hover:opacity-100',
      )}
      style={{ left: `calc(50% + ${offset * STEP - SIZE / 2}px)`, width: SIZE, height: SIZE, marginTop: -SIZE / 2 }}
    >
      {url && <img src={url} alt="" draggable={false} className="size-full object-cover" />}
      {item.kind === 'video' && (
        <span className="absolute right-1 bottom-1 flex size-4 items-center justify-center rounded-full bg-black/60">
          <Play className="size-2 fill-white text-white" />
        </span>
      )}
    </button>
  );
});

/**
 * Bande de vignettes sous la photo, centrée sur l'élément affiché : un clic y amène. Seules les
 * vignettes qui tiennent dans la largeur existent, quelle que soit la taille de la liste.
 */
export function Filmstrip({ items, index, onSelect }: { items: MediaItem[]; index: number; onSelect: (index: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const reach = Math.ceil(width / 2 / STEP) + 1;
  const start = Math.max(0, index - reach);
  const end = Math.min(items.length, index + reach + 1);

  return (
    <div ref={ref} role="group" aria-label="Bande de vignettes" className="relative h-full overflow-hidden">
      {items.slice(start, end).map((item, position) => {
        const at = start + position;
        return <StripThumb key={item.id} item={item} offset={at - index} current={at === index} onSelect={() => onSelect(at)} />;
      })}
    </div>
  );
}
