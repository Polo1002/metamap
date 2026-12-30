import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { APP_HEADER_HEIGHT, STATUS_BAR_HEIGHT, useScrollPosition, type ScrollFrame } from '../hooks/useGalleryScroll';
import { headerAt, headerBlocks, TITLE_PAD, type GalleryLayout } from '../lib/galleryLayout';

/** Marge en haut et en bas de la frise. */
const PAD = 14;
/** Écart minimal entre deux années écrites, en pixels. */
const LABEL_GAP = 22;
/** Au-delà de ce déplacement, un appui devient un glissement (sinon c'est un clic, aligné sur le mois). */
const DRAG_THRESHOLD = 4;

interface Geometry {
  /** Hauteur utile de la frise. */
  track: number;
  /** Hauteur que l'on peut faire défiler dans la galerie. */
  scrollable: number;
  /** Position actuelle, en pixels depuis le haut de la galerie. */
  position: number;
}

/**
 * Frise chronologique à droite de la galerie : les années, un repère pour la position actuelle et,
 * au survol, le mois visé. Un clic amène au début du mois, un glissement fait défiler en continu.
 * Au clavier : flèches haut et bas pour le mois précédent ou suivant, Page haut et bas pour l'année.
 */
export default function GalleryTimeline({ rootRef, layout }: { rootRef: RefObject<HTMLDivElement | null>; layout: GalleryLayout }) {
  const headers = useMemo(() => headerBlocks(layout), [layout]);
  const frameRef = useRef<ScrollFrame | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startY: number; moved: boolean } | null>(null);
  const [geometry, setGeometry] = useState<Geometry>({ track: 0, scrollable: 1, position: 0 });
  const [hover, setHover] = useState<number | null>(null);

  useScrollPosition(
    rootRef,
    (position, frame) => {
      frameRef.current = frame;
      const next: Geometry = {
        track: Math.max(0, window.innerHeight - APP_HEADER_HEIGHT - STATUS_BAR_HEIGHT - 2 * PAD),
        scrollable: Math.max(1, layout.height - frame.height()),
        position: Math.min(Math.max(position, 0), layout.height),
      };
      setGeometry((current) =>
        current.track === next.track && current.scrollable === next.scrollable && Math.abs(current.position - next.position) < 1 ? current : next,
      );
    },
    layout,
  );

  const { track, scrollable, position } = geometry;
  const toTrack = (y: number) => Math.min(Math.max(y / scrollable, 0), 1) * track;
  const toGallery = (trackY: number) => (Math.min(Math.max(trackY, 0), track) / Math.max(track, 1)) * scrollable;

  // Années : écrites à la hauteur de leur premier mois, sans se chevaucher.
  const years = useMemo(() => {
    const result: Array<{ year: string; y: number }> = [];
    let lastYear = '';
    let lastY = Number.NEGATIVE_INFINITY;
    for (const header of headers) {
      const year = header.groupKey.slice(0, 4);
      if (year === lastYear) continue;
      lastYear = year;
      const y = Math.min(Math.max(header.top / scrollable, 0), 1) * track;
      if (y - lastY < LABEL_GAP) continue;
      result.push({ year, y });
      lastY = y;
    }
    return result;
  }, [headers, scrollable, track]);

  const showMonths = headers.length <= track / 5;
  const current = headerAt(headers, position + TITLE_PAD + 1);
  const hovered = hover === null ? -1 : headerAt(headers, toGallery(hover) + 1);

  const scrollTo = (y: number) => frameRef.current?.scrollTo(y);
  const goToHeader = (index: number) => {
    const header = headers[Math.min(Math.max(index, 0), headers.length - 1)];
    if (header) scrollTo(header.top - TITLE_PAD);
  };

  const localY = (event: PointerEvent) => event.clientY - (railRef.current?.getBoundingClientRect().top ?? 0) - PAD;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startY: event.clientY, moved: false };
    document.documentElement.classList.add('is-scrubbing');
  };

  const endDrag = () => {
    drag.current = null;
    document.documentElement.classList.remove('is-scrubbing');
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const y = localY(event);
    setHover(y);
    const state = drag.current;
    if (!state) return;
    if (!state.moved && Math.abs(event.clientY - state.startY) > DRAG_THRESHOLD) state.moved = true;
    if (state.moved) scrollTo(toGallery(y));
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    endDrag();
    if (state && !state.moved) goToHeader(headerAt(headers, toGallery(localY(event)) + 1));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const index = Math.max(current, 0);
    const yearOf = (i: number) => headers[i]?.groupKey.slice(0, 4);
    let target: number | null = null;
    if (event.key === 'ArrowDown') target = index + 1;
    else if (event.key === 'ArrowUp') target = index - 1;
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = headers.length - 1;
    else if (event.key === 'PageDown' || event.key === 'PageUp') {
      const step = event.key === 'PageDown' ? 1 : -1;
      target = index;
      while (headers[target + step] && yearOf(target + step) === yearOf(index)) target += step;
      target += step;
      // Remonter d'une année amène au début de l'année précédente.
      while (step < 0 && headers[target - 1] && yearOf(target - 1) === yearOf(target)) target -= 1;
    }
    if (target === null) return;
    event.preventDefault();
    goToHeader(target);
  };

  const shown = headers.length > 1 && track > 0;
  // L'ascenseur de la fenêtre laisse la place à la frise (voir index.css), et revient avec les autres pages.
  useLayoutEffect(() => {
    if (!shown) return;
    document.documentElement.classList.add('has-timeline');
    return () => document.documentElement.classList.remove('has-timeline', 'is-scrubbing');
  }, [shown]);

  if (!shown) return null;

  return (
    <div
      ref={railRef}
      role="slider"
      tabIndex={0}
      aria-label="Frise chronologique"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={headers.length - 1}
      aria-valuenow={Math.max(current, 0)}
      aria-valuetext={headers[Math.max(current, 0)]?.label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={endDrag}
      onPointerLeave={() => !drag.current && setHover(null)}
      onKeyDown={onKeyDown}
      className="group/timeline fixed right-0 bottom-[33px] z-20 w-14 cursor-ns-resize touch-none select-none outline-none focus-visible:bg-surface-2/80"
      style={{ top: APP_HEADER_HEIGHT }}
    >
      <div className="absolute inset-x-0" style={{ top: PAD, height: track }}>
        {/* Fil de la frise */}
        <div className="absolute top-0 right-3 bottom-0 w-px bg-line transition-colors group-hover/timeline:bg-line-strong" />

        {showMonths &&
          headers.map((header) => (
            <div key={header.key} className="absolute right-[10px] size-[5px] -translate-y-1/2 rounded-full bg-line-strong" style={{ top: toTrack(header.top) }} />
          ))}

        {years.map(({ year, y }) => (
          <span key={year} className="absolute right-6 -translate-y-1/2 text-xs font-medium text-muted tabular-nums" style={{ top: y }}>
            {year}
          </span>
        ))}

        {/* Position actuelle */}
        <div className="absolute right-1.5 h-[3px] w-4 -translate-y-1/2 rounded-full bg-accent" style={{ top: toTrack(position) }} />

        {hover !== null && hovered >= 0 && (
          <div className="pointer-events-none absolute right-0 left-0 -translate-y-1/2" style={{ top: Math.min(Math.max(hover, 0), track) }}>
            <div className="ml-auto h-px w-full bg-ink/70" />
            <span className="absolute top-1/2 right-full mr-1 -translate-y-1/2 rounded-md bg-ink px-2 py-1 text-[13px] font-medium whitespace-nowrap text-paper shadow-lg">
              {headers[hovered].label}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
