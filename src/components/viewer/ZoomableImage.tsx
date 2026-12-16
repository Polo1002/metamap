import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { cn } from '../../lib/utils';

export interface ZoomHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
}

interface ZoomableImageProps {
  src: string;
  alt: string;
  onScaleChange?: (scale: number) => void;
  onError?: () => void;
}

interface Transform {
  scale: number;
  x: number;
  y: number;
}

const MIN_SCALE = 1;
const MAX_SCALE = 12;
const CLICK_ZOOM = 2.5;
const DRAG_THRESHOLD = 4;

const IDENTITY: Transform = { scale: 1, x: 0, y: 0 };

/**
 * Image zoomable : molette ou pincement (pavé tactile) pour zoomer sous le curseur, glisser pour se déplacer,
 * clic pour basculer entre vue entière et zoom. Une mini-carte montre la zone affichée.
 */
export const ZoomableImage = forwardRef<ZoomHandle, ZoomableImageProps>(function ZoomableImage({ src, alt, onScaleChange, onError }, ref) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const [transform, setTransform] = useState<Transform>(IDENTITY);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; lastX: number; lastY: number; moved: boolean; pointerId: number } | null>(null);

  /** Taille de l'image affichée sans zoom (ajustée au conteneur). */
  const fitted = useCallback(() => {
    const container = containerRef.current;
    if (!container || !natural) return null;
    const { width: cw, height: ch } = container.getBoundingClientRect();
    const fit = Math.min(cw / natural.width, ch / natural.height);
    return { cw, ch, dw: natural.width * fit, dh: natural.height * fit };
  }, [natural]);

  const clamp = useCallback(
    (next: Transform): Transform => {
      const size = fitted();
      if (!size || next.scale <= MIN_SCALE) return IDENTITY;
      const maxX = Math.max(0, (size.dw * next.scale - size.cw) / 2);
      const maxY = Math.max(0, (size.dh * next.scale - size.ch) / 2);
      return {
        scale: next.scale,
        x: Math.min(maxX, Math.max(-maxX, next.x)),
        y: Math.min(maxY, Math.max(-maxY, next.y)),
      };
    },
    [fitted],
  );

  /** Zoom en gardant fixe le point (px, py), exprimé depuis le centre du conteneur. */
  const zoomAt = useCallback(
    (targetScale: number, px = 0, py = 0) => {
      setTransform((current) => {
        const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, targetScale));
        const ratio = scale / current.scale;
        return clamp({ scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio });
      });
    },
    [clamp],
  );

  const pointFromEvent = (clientX: number, clientY: number) => {
    const rect = containerRef.current!.getBoundingClientRect();
    return { px: clientX - rect.left - rect.width / 2, py: clientY - rect.top - rect.height / 2 };
  };

  useImperativeHandle(
    ref,
    () => ({
      zoomIn: () => setTransform((current) => clamp({ ...current, scale: Math.min(MAX_SCALE, current.scale * 1.6) })),
      zoomOut: () => setTransform((current) => clamp({ ...current, scale: current.scale / 1.6 })),
      reset: () => setTransform(IDENTITY),
    }),
    [clamp],
  );

  useEffect(() => {
    onScaleChange?.(transform.scale);
  }, [transform.scale, onScaleChange]);

  // Écouteur « non passif » : indispensable pour empêcher le zoom de la page lors d'un pincement sur pavé tactile.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const intensity = event.ctrlKey ? 0.012 : 0.0025;
      const rect = container.getBoundingClientRect();
      const px = event.clientX - rect.left - rect.width / 2;
      const py = event.clientY - rect.top - rect.height / 2;
      setTransform((current) => {
        const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, current.scale * Math.exp(-event.deltaY * intensity)));
        const ratio = scale / current.scale;
        return clamp({ scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio });
      });
    };
    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, [clamp]);

  // Garde l'image cadrée si la fenêtre change de taille (ouverture du panneau d'infos, par exemple).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => {
      setBox({ width: entry.contentRect.width, height: entry.contentRect.height });
      setTransform((current) => clamp(current));
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [clamp]);

  const zoomed = transform.scale > 1.01;
  let viewport: { left: number; top: number; width: number; height: number } | null = null;
  if (zoomed && box && natural) {
    const fit = Math.min(box.width / natural.width, box.height / natural.height);
    const size = { cw: box.width, ch: box.height, dw: natural.width * fit, dh: natural.height * fit };
    const fw = Math.min(1, size.cw / (size.dw * transform.scale));
    const fh = Math.min(1, size.ch / (size.dh * transform.scale));
    const fx = 0.5 - (size.cw / 2 + transform.x) / (size.dw * transform.scale);
    const fy = 0.5 - (size.ch / 2 + transform.y) / (size.dh * transform.scale);
    viewport = {
      left: Math.min(1 - fw, Math.max(0, fx)),
      top: Math.min(1 - fh, Math.max(0, fy)),
      width: fw,
      height: fh,
    };
  }
  const miniAspect = natural ? natural.width / natural.height : 1;

  return (
    <div
      ref={containerRef}
      className={cn('absolute inset-0 touch-none overflow-hidden', zoomed ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in')}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        dragRef.current = { startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY, moved: false, pointerId: event.pointerId };
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag) return;
        const dx = event.clientX - drag.lastX;
        const dy = event.clientY - drag.lastY;
        if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > DRAG_THRESHOLD) {
          drag.moved = true;
          if (zoomed) {
            event.currentTarget.setPointerCapture(drag.pointerId);
            setDragging(true);
          }
        }
        if (drag.moved && zoomed) setTransform((current) => clamp({ ...current, x: current.x + dx, y: current.y + dy }));
        drag.lastX = event.clientX;
        drag.lastY = event.clientY;
      }}
      onPointerUp={(event) => {
        const drag = dragRef.current;
        dragRef.current = null;
        setDragging(false);
        if (!drag || drag.moved) return;
        if (zoomed) {
          setTransform(IDENTITY);
        } else {
          const { px, py } = pointFromEvent(event.clientX, event.clientY);
          zoomAt(CLICK_ZOOM, px, py);
        }
      }}
      onPointerCancel={() => {
        dragRef.current = null;
        setDragging(false);
      }}
    >
      <img
        src={src}
        alt={alt}
        draggable={false}
        onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        onError={onError}
        className={cn('absolute inset-0 size-full object-contain select-none', !dragging && 'transition-transform duration-150 ease-out')}
        style={{ transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})` }}
      />

      {viewport && (
        <div className="pointer-events-none absolute top-20 left-4 overflow-hidden rounded-md border border-white/25 bg-black/50 shadow-lg" style={miniAspect >= 1 ? { width: 132, height: 132 / miniAspect } : { height: 132, width: 132 * miniAspect }}>
          <img src={src} alt="" className="size-full object-cover opacity-60" />
          <div
            className="absolute border-2 border-white bg-white/10"
            style={{ left: `${viewport.left * 100}%`, top: `${viewport.top * 100}%`, width: `${viewport.width * 100}%`, height: `${viewport.height * 100}%` }}
          />
        </div>
      )}
    </div>
  );
});
