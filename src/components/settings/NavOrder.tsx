import { GripVertical } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { CoreViewId, NavItemConfig, NavSection } from '../../types';
import { APP_HEADER_HEIGHT } from '../../hooks/useGalleryScroll';
import { navBySection, nearestSlot, placeNav, sameNav, slotShifts, stepNav, type NavSlot, type NavSlotEntry } from '../../lib/navOrder';
import { LOCKED_VIEWS, NAV_LABELS, NAV_SECTION_LABELS } from '../../lib/settings';
import { cn } from '../../lib/utils';
import { NAV_ICONS } from '../Sidebar';
import { Switch } from '../ui/Switch';

/** Au-delà de ce déplacement (px), un appui sur une ligne devient un glisser. */
const DRAG_THRESHOLD = 4;
/** Près du haut ou du bas de la fenêtre, la page défile pendant le glisser, tant que la liste dépasse de ce côté. */
const EDGE = 40;

interface Held {
  id: CoreViewId;
  /** Liste mesurée au début du geste : elle ne change pas tant que l'onglet est tenu. */
  entries: NavSlotEntry[];
  top: number;
  height: number;
  /** Déplacement du pointeur depuis l'appui, défilement de la page compris. */
  delta: number;
  slot: NavSlot;
}

interface NavOrderProps {
  nav: NavItemConfig[];
  onChange: (nav: NavItemConfig[]) => void;
}

/** Où se trouve un onglet, lu par les lecteurs d'écran après un déplacement au clavier. */
function describePlace(nav: readonly NavItemConfig[], id: CoreViewId): string {
  const group = navBySection(nav).find(({ items }) => items.some((item) => item.id === id))!;
  const rank = group.items.findIndex((item) => item.id === id) + 1;
  return `${NAV_LABELS[id]} : ${rank} sur ${group.items.length} dans ${NAV_SECTION_LABELS[group.section]}`;
}

/**
 * Onglets de la barre latérale, à glisser dans l'ordre voulu, d'une rubrique à l'autre. Fait au
 * pointeur, comme `useTileDrag` : l'application Mac réserve le glisser-déposer du navigateur aux
 * dossiers du Finder. Au clavier : flèches haut et bas sur la poignée.
 */
export function NavOrder({ nav, onChange }: NavOrderProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const [held, setHeldState] = useState<Held | null>(null);
  // Lu par les écoutes du geste, sans attendre un rendu.
  const heldRef = useRef<Held | null>(null);
  const setHeld = (next: Held | null) => {
    heldRef.current = next;
    setHeldState(next);
  };
  const stopRef = useRef<(() => void) | null>(null);
  const [announcement, setAnnouncement] = useState('');
  /** Après un dépôt : l'onglet glisse de l'endroit où on l'a lâché jusqu'à sa place. */
  const settleRef = useRef<{ id: CoreViewId; from: number } | null>(null);
  const refocusRef = useRef<CoreViewId | null>(null);

  const shifts = useMemo(() => (held ? slotShifts(held.entries, held.id, held.slot) : null), [held]);
  const rowOf = (id: CoreViewId) => listRef.current?.querySelector<HTMLElement>(`[data-nav="${id}"]`) ?? null;

  // Quitter les réglages en plein geste l'abandonne.
  useEffect(() => () => stopRef.current?.(), []);

  useLayoutEffect(() => {
    const settle = settleRef.current;
    settleRef.current = null;
    if (settle && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      rowOf(settle.id)?.animate([{ transform: `translateY(${settle.from}px)` }, { transform: 'none' }], { duration: 160, easing: 'ease-out' });
    }
    // Une ligne déplacée dans la page perd le clavier : on le lui rend.
    const refocus = refocusRef.current;
    refocusRef.current = null;
    if (refocus) rowOf(refocus)?.querySelector<HTMLElement>('[data-handle]')?.focus();
  });

  const begin = (id: CoreViewId, event: ReactPointerEvent<HTMLElement>) => {
    const list = listRef.current;
    if (event.button !== 0 || heldRef.current || !list) return;
    const target = event.target as HTMLElement;
    if (target.closest('[role="switch"]')) return;
    // Au doigt, toute la ligne sert à faire défiler la page : seule la poignée déplace l'onglet.
    if (event.pointerType !== 'mouse' && !target.closest('[data-handle]')) return;

    const pointerId = event.pointerId;
    const startY = event.clientY + window.scrollY;
    let clientY = event.clientY;
    let frame = 0;

    const pickUp = (): Held | null => {
      const elements = Array.from(list.children) as HTMLElement[];
      const entries = elements.map((element) => ({
        key: element.dataset.nav ?? element.dataset.section!,
        section: element.dataset.section as NavSection,
        header: element.dataset.nav === undefined,
        height: element.offsetHeight,
      }));
      const at = entries.findIndex((entry) => entry.key === id);
      if (at === -1) return null;
      const top = entries.slice(0, at).reduce((sum, entry) => sum + entry.height, 0);
      const { section, items } = navBySection(nav).find((group) => group.items.some((item) => item.id === id))!;
      return { id, entries, top, height: entries[at].height, delta: 0, slot: { section, index: items.findIndex((item) => item.id === id) } };
    };

    const follow = () => {
      const delta = clientY + window.scrollY - startY;
      let current = heldRef.current;
      if (!current) {
        if (Math.abs(delta) < DRAG_THRESHOLD) return;
        current = pickUp();
        if (!current) return;
        document.documentElement.classList.add('is-dragging-tiles');
        frame = requestAnimationFrame(scrollAtEdge);
      }
      const others = current.entries.filter((entry) => entry.key !== id);
      const slot = nearestSlot(others, current.top + current.height / 2 + delta, current.height) ?? current.slot;
      setHeld({ ...current, delta, slot });
    };

    const scrollAtEdge = () => {
      const above = APP_HEADER_HEIGHT + EDGE - clientY;
      const below = clientY - (window.innerHeight - EDGE);
      const before = window.scrollY;
      const rect = list.getBoundingClientRect();
      if (above > 0 && rect.top < APP_HEADER_HEIGHT) window.scrollBy(0, -Math.min(above / 5, 8));
      else if (below > 0 && rect.bottom > window.innerHeight) window.scrollBy(0, Math.min(below / 5, 8));
      if (window.scrollY !== before) follow();
      frame = requestAnimationFrame(scrollAtEdge);
    };

    const stop = () => {
      stopRef.current = null;
      cancelAnimationFrame(frame);
      document.documentElement.classList.remove('is-dragging-tiles');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
    };
    const release = (drop: boolean) => {
      stop();
      const current = heldRef.current;
      if (!current) return;
      setHeld(null);
      const next = drop ? placeNav(nav, id, current.slot.section, current.slot.index) : nav;
      const shift = drop ? (slotShifts(current.entries, id, current.slot).get(id) ?? 0) : 0;
      settleRef.current = { id, from: current.delta - shift };
      if (!sameNav(next, nav)) onChange(next);
    };
    const move = (moved: PointerEvent) => {
      if (moved.pointerId !== pointerId) return;
      clientY = moved.clientY;
      follow();
    };
    const up = (released: PointerEvent) => {
      if (released.pointerId === pointerId) release(true);
    };
    const cancel = () => release(false);
    const key = (pressed: globalThis.KeyboardEvent) => {
      if (pressed.key !== 'Escape' || !heldRef.current) return;
      pressed.preventDefault();
      pressed.stopPropagation();
      release(false);
    };

    stopRef.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
  };

  const step = (id: CoreViewId, event: KeyboardEvent) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const next = stepNav(nav, id, event.key === 'ArrowUp' ? -1 : 1);
    if (sameNav(next, nav)) return;
    refocusRef.current = id;
    setAnnouncement(describePlace(next, id));
    onChange(next);
  };

  /** Style d'un élément pendant le glisser : l'onglet tenu suit le pointeur, les autres s'écartent. */
  const styleOf = (key: string) => {
    if (!held || !shifts) return undefined;
    return { transform: `translateY(${key === held.id ? held.delta : (shifts.get(key) ?? 0)}px)` };
  };

  return (
    <div>
      <ul ref={listRef} aria-label="Onglets de la barre latérale" className="-mx-2 py-2">
        {navBySection(nav).flatMap(({ section, items }) => [
          <li
            key={section}
            data-section={section}
            style={styleOf(section)}
            className={cn('flex items-baseline gap-2 px-2 pt-3 pb-1.5 text-[13px] font-medium text-faint first:pt-1', held && 'transition-transform duration-150')}
          >
            {NAV_SECTION_LABELS[section]}
            {items.length === 0 && <span className="font-normal">Vide : glissez-y un onglet</span>}
          </li>,
          ...items.map((item) => {
            const Icon = NAV_ICONS[item.id];
            const label = NAV_LABELS[item.id];
            const isHeld = held?.id === item.id;
            return (
              <li
                key={item.id}
                data-nav={item.id}
                data-section={section}
                style={styleOf(item.id)}
                onPointerDown={(event) => begin(item.id, event)}
                className={cn(
                  'group flex h-11 cursor-grab items-center gap-2.5 rounded-lg pr-2 pl-1 select-none',
                  held ? !isHeld && 'transition-transform duration-150' : 'hover:bg-surface-2',
                  isHeld && 'relative z-10 bg-surface shadow-lg ring-1 ring-line-strong dark:bg-surface-3',
                )}
              >
                <button
                  type="button"
                  data-handle
                  aria-label={`Déplacer ${label}`}
                  title="Glisser pour déplacer (ou flèches haut et bas)"
                  onKeyDown={(event) => step(item.id, event)}
                  className="flex h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-faint/70 group-hover:text-muted"
                >
                  <GripVertical className="size-4" />
                </button>
                <Icon className={cn('size-[18px] shrink-0', item.visible ? 'text-muted' : 'text-faint/60')} />
                <span className={cn('min-w-0 flex-1 truncate', !item.visible && 'text-faint')}>{label}</span>
                <Switch
                  label={`Afficher ${label}`}
                  checked={item.visible}
                  disabled={LOCKED_VIEWS.has(item.id)}
                  onChange={(visible) => onChange(nav.map((entry) => (entry.id === item.id ? { ...entry, visible } : entry)))}
                />
              </li>
            );
          }),
        ])}
      </ul>
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
