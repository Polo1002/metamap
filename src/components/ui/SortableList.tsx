import { GripVertical } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { cn } from '../../lib/utils';

interface SortableListProps<T> {
  label: string;
  items: readonly T[];
  keyOf: (item: T) => string;
  nameOf: (item: T) => string;
  onMove: (key: string, index: number) => void;
  children: (item: T, index: number) => ReactNode;
}

interface Held {
  key: string;
  from: number;
  to: number;
  delta: number;
  /** Milieu et hauteur de chaque ligne au début du geste. */
  rows: Array<{ middle: number; height: number }>;
}

/** Petite liste à glisser dans l'ordre voulu, par sa poignée ; au clavier : flèches haut et bas sur la poignée. */
export function SortableList<T>({ label, items, keyOf, nameOf, onMove, children }: SortableListProps<T>) {
  const listRef = useRef<HTMLUListElement>(null);
  const startRef = useRef(0);
  const refocusRef = useRef<string | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const keys = items.map(keyOf);
  const order = keys.join('\n');

  // La liste a changé toute seule (un dossier vient de commencer) : le geste en cours n'a plus de sens.
  const [heldOrder, setHeldOrder] = useState(order);
  if (heldOrder !== order) {
    setHeldOrder(order);
    setHeld(null);
  }

  // Une ligne déplacée dans la page perd le clavier : on le lui rend.
  useLayoutEffect(() => {
    const key = refocusRef.current;
    refocusRef.current = null;
    if (key) listRef.current?.querySelectorAll<HTMLElement>('[data-handle]')[keys.indexOf(key)]?.focus();
  });

  const active = held !== null;
  useEffect(() => {
    if (!active) return;
    const cancel = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setHeld(null);
    };
    window.addEventListener('keydown', cancel, true);
    return () => window.removeEventListener('keydown', cancel, true);
  }, [active]);

  const begin = (key: string, event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !listRef.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    startRef.current = event.clientY;
    const rows = Array.from(listRef.current.children, (row) => {
      const { top, height } = row.getBoundingClientRect();
      return { middle: top + height / 2, height };
    });
    const from = keys.indexOf(key);
    setHeld({ key, from, to: from, delta: 0, rows });
  };

  const follow = (event: PointerEvent) => {
    if (!held) return;
    const delta = event.clientY - startRef.current;
    const middle = held.rows[held.from].middle + delta;
    setHeld({ ...held, delta, to: held.rows.filter((row, index) => index !== held.from && row.middle < middle).length });
  };

  const release = () => {
    if (!held) return;
    setHeld(null);
    if (held.to !== held.from) onMove(held.key, held.to);
  };

  const step = (key: string, event: KeyboardEvent) => {
    const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    const to = keys.indexOf(key) + delta;
    if (!delta) return;
    event.preventDefault();
    if (to < 0 || to >= keys.length) return;
    refocusRef.current = key;
    setAnnouncement(`${nameOf(items[to - delta])} : ${to + 1} sur ${keys.length}`);
    onMove(key, to);
  };

  const shiftOf = (index: number) => {
    if (!held) return undefined;
    if (index === held.from) return held.delta;
    const { height } = held.rows[held.from];
    if (index > held.from && index <= held.to) return -height;
    if (index < held.from && index >= held.to) return height;
    return 0;
  };

  return (
    <>
      <ul ref={listRef} aria-label={label}>
        {items.map((item, index) => {
          const key = keys[index];
          const isHeld = held?.key === key;
          const shift = shiftOf(index);
          return (
            <li
              key={key}
              style={shift === undefined ? undefined : { transform: `translateY(${shift}px)` }}
              className={cn(
                'flex min-h-11 items-center gap-1.5 rounded-lg select-none',
                held && !isHeld && 'transition-transform duration-150',
                isHeld && 'relative z-10 bg-surface shadow-lg ring-1 ring-line-strong dark:bg-surface-3',
              )}
            >
              <button
                type="button"
                data-handle
                aria-label={`Déplacer ${nameOf(item)}`}
                title="Glisser pour déplacer (ou flèches haut et bas)"
                onPointerDown={(event) => begin(key, event)}
                onPointerMove={follow}
                onPointerUp={release}
                onPointerCancel={() => setHeld(null)}
                onKeyDown={(event) => step(key, event)}
                className="flex h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-faint hover:text-muted"
              >
                <GripVertical className="size-4" />
              </button>
              {children(item, index)}
            </li>
          );
        })}
      </ul>
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </>
  );
}
