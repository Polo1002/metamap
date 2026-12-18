import { useEffect, useRef, useState, type RefObject } from 'react';
import { APP_HEADER_HEIGHT, STATUS_BAR_HEIGHT } from './useGalleryScroll';

/**
 * Sélection au rectangle : un glisser commencé hors d'une vignette dessine un rectangle et choisit
 * les vignettes qu'il touche (en plus de la sélection en cours avec Maj ou ⌘). Près du haut ou du
 * bas de la fenêtre, la page défile. Les vignettes sont repérées par leur attribut `data-id`.
 */

export interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Appelé à chaque changement : les éléments touchés, ou null à la fin du geste. */
export type MarqueeHandler = (ids: string[] | null, additive: boolean) => void;

const START_DISTANCE = 4;
const EDGE = 48;
const MAX_SPEED = 22;
const IGNORED = 'button, a, input, select, textarea, label, [role="slider"], [role="menu"], [data-id], [data-no-marquee]';

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const intersects = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

export function useMarquee(areaRef: RefObject<HTMLElement | null>, onChange: MarqueeHandler | undefined): MarqueeRect | null {
  const [rect, setRect] = useState<MarqueeRect | null>(null);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const enabled = onChange !== undefined;

  useEffect(() => {
    if (!enabled) return;

    // Écouté sur le document : la zone peut être recréée (changement de vue) sans perdre le geste.
    const onPointerDown = (down: PointerEvent) => {
      const area = areaRef.current;
      const target = down.target as HTMLElement;
      if (!area?.contains(target) || down.button !== 0 || down.pointerType !== 'mouse' || target.closest(IGNORED)) return;
      const additive = down.shiftKey || down.metaKey || down.ctrlKey;
      const start = { x: down.clientX + window.scrollX, y: down.clientY + window.scrollY };
      let pointer = { x: down.clientX, y: down.clientY };
      let started = false;
      let frame = 0;
      let lastKey = '';
      // Vignettes vues pendant le geste (position dans la page) : elles restent comptées si elles sortent de l'écran.
      const seen = new Map<string, Box>();

      const update = () => {
        frame = 0;
        // Défilement près des bords.
        const top = APP_HEADER_HEIGHT + EDGE;
        const bottom = window.innerHeight - STATUS_BAR_HEIGHT - EDGE;
        const speed =
          pointer.y < top ? -Math.min(MAX_SPEED, (top - pointer.y) / 2) : pointer.y > bottom ? Math.min(MAX_SPEED, (pointer.y - bottom) / 2) : 0;
        if (speed !== 0) window.scrollBy(0, speed);

        const current = { x: pointer.x + window.scrollX, y: pointer.y + window.scrollY };
        const box = { left: Math.min(start.x, current.x), top: Math.min(start.y, current.y), right: Math.max(start.x, current.x), bottom: Math.max(start.y, current.y) };
        for (const tile of area.querySelectorAll<HTMLElement>('[data-id]')) {
          const r = tile.getBoundingClientRect();
          seen.set(tile.dataset.id!, { left: r.left + window.scrollX, top: r.top + window.scrollY, right: r.right + window.scrollX, bottom: r.bottom + window.scrollY });
        }
        const ids: string[] = [];
        for (const [id, tile] of seen) if (intersects(box, tile)) ids.push(id);
        const key = ids.join('\n');
        if (key !== lastKey) {
          lastKey = key;
          onChangeRef.current?.(ids, additive);
        }
        setRect({ left: box.left - window.scrollX, top: box.top - window.scrollY, width: box.right - box.left, height: box.bottom - box.top });
        if (speed !== 0) frame = requestAnimationFrame(update);
      };

      const move = (event: PointerEvent) => {
        pointer = { x: event.clientX, y: event.clientY };
        if (!started) {
          if (Math.hypot(pointer.x - down.clientX, pointer.y - down.clientY) < START_DISTANCE) return;
          started = true;
          window.getSelection()?.removeAllRanges();
          document.documentElement.classList.add('is-marquee');
          onChangeRef.current?.([], additive);
        }
        if (!frame) frame = requestAnimationFrame(update);
      };
      const finish = () => {
        cancelAnimationFrame(frame);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        window.removeEventListener('keydown', onKey, true);
        document.documentElement.classList.remove('is-marquee');
        if (started) {
          setRect(null);
          onChangeRef.current?.(null, additive);
        }
      };
      const onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        finish();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      window.addEventListener('keydown', onKey, true);
    };

    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [areaRef, enabled]);

  return rect;
}
