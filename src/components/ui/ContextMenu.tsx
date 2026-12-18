import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const MARGIN = 8;

interface ContextMenuProps {
  x: number;
  y: number;
  label: string;
  /** Page affichée (menu principal, liste des albums…) : le focus revient au premier choix quand elle change. */
  page?: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Menu contextuel (clic droit) : placé sous le pointeur sans déborder de la fenêtre, fermé par un clic
 * ailleurs, Échap, le défilement ou un changement de taille. Flèches haut et bas pour se déplacer.
 */
export function ContextMenu({ x, y, label, page, onClose, children }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  // Placement : à droite et sous le pointeur, sinon de l'autre côté. Recalculé quand le contenu change (sous-menu).
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const place = () => {
      const { width, height } = menu.getBoundingClientRect();
      const left = x + width + MARGIN > window.innerWidth ? Math.max(MARGIN, x - width) : x;
      const top = y + height + MARGIN > window.innerHeight ? Math.max(MARGIN, window.innerHeight - height - MARGIN) : y;
      setPosition((current) => (current?.left === left && current.top === top ? current : { left, top }));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [x, y]);

  useEffect(() => {
    const close = () => onCloseRef.current();
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    // Défiler la page ferme le menu ; défiler dans le menu (longue liste d'albums), non.
    const onScroll = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        const index = items.indexOf(document.activeElement as HTMLElement);
        const next = event.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
        items[next]?.focus();
      } else if (event.key === 'Tab') {
        event.preventDefault();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, []);

  // Le premier choix reçoit le focus : le menu s'utilise aussi au clavier.
  const placed = position !== null;
  useEffect(() => {
    if (placed) ref.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus({ preventScroll: true });
  }, [placed, page]);

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      onContextMenu={(event) => event.preventDefault()}
      className="fixed z-[90] max-h-[calc(100vh-16px)] min-w-60 animate-scale-in overflow-y-auto rounded-xl border border-line bg-surface py-1.5 shadow-xl"
      style={position ?? { left: x, top: y, visibility: 'hidden' }}
    >
      {children}
    </div>
  );
}
