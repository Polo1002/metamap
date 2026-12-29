import type { CoreViewId, NavItemConfig, NavSection } from '../types';

/** Rubriques de la barre latérale, de haut en bas. */
export const NAV_SECTIONS: readonly NavSection[] = ['main', 'collections', 'bottom'];

/** Onglets rangés par rubrique, dans l'ordre affiché. */
export function navBySection(nav: readonly NavItemConfig[]): Array<{ section: NavSection; items: NavItemConfig[] }> {
  return NAV_SECTIONS.map((section) => ({ section, items: nav.filter((item) => item.section === section) }));
}

/** Met l'onglet `id` dans la rubrique `section`, après `index` autres onglets de cette rubrique. */
export function placeNav(nav: readonly NavItemConfig[], id: CoreViewId, section: NavSection, index: number): NavItemConfig[] {
  const moved = nav.find((item) => item.id === id);
  if (!moved) return [...nav];
  return navBySection(nav.filter((item) => item.id !== id)).flatMap((group) => {
    if (group.section !== section) return group.items;
    return [...group.items.slice(0, index), { ...moved, section }, ...group.items.slice(index)];
  });
}

/** Déplace un onglet d'un cran ; au bord d'une rubrique, il passe dans la voisine. */
export function stepNav(nav: readonly NavItemConfig[], id: CoreViewId, delta: 1 | -1): NavItemConfig[] {
  const groups = navBySection(nav);
  const at = groups.findIndex((group) => group.items.some((item) => item.id === id));
  if (at === -1) return [...nav];
  const { section, items } = groups[at];
  const index = items.findIndex((item) => item.id === id) + delta;
  if (index >= 0 && index < items.length) return placeNav(nav, id, section, index);
  const next = groups[at + delta];
  if (!next) return groups.flatMap((group) => group.items);
  return placeNav(nav, id, next.section, delta === 1 ? 0 : next.items.length);
}

/** Même ordre, mêmes rubriques et mêmes onglets masqués ? */
export function sameNav(a: readonly NavItemConfig[], b: readonly NavItemConfig[]): boolean {
  const key = (nav: readonly NavItemConfig[]) => navBySection(nav).map((group) => group.items.map((item) => `${item.id}:${item.visible}`).join());
  return key(a).join('|') === key(b).join('|');
}

/** Élément de la liste affichée : titre de rubrique ou onglet, avec sa hauteur à l'écran. */
export interface NavSlotEntry {
  key: string;
  section: NavSection;
  header: boolean;
  height: number;
}

export interface NavSlot {
  section: NavSection;
  index: number;
}

/**
 * Où poser l'onglet tenu : l'emplacement dont le milieu est le plus proche de `center`. `entries` est
 * la liste sans cet onglet : le résultat ne dépend donc pas de l'endroit où il se trouve pendant le
 * glisser, et la liste ne tremble pas.
 */
export function nearestSlot(entries: readonly NavSlotEntry[], center: number, height: number): NavSlot | null {
  let best: NavSlot | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  let bottom = 0;
  let index = 0;
  for (const entry of entries) {
    bottom += entry.height;
    index = entry.header ? 0 : index + 1;
    const distance = Math.abs(bottom + height / 2 - center);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { section: entry.section, index };
    }
  }
  return best;
}

/** Déplacement (px) de chaque élément de la liste pour faire place à l'onglet `key` à son nouvel emplacement. */
export function slotShifts(entries: readonly NavSlotEntry[], key: string, slot: NavSlot): Map<string, number> {
  const others = entries.filter((entry) => entry.key !== key);
  const at = others.findIndex((entry) => entry.header && entry.section === slot.section) + 1 + slot.index;
  const after = [...others.slice(0, at), ...entries.filter((entry) => entry.key === key), ...others.slice(at)];
  const tops = (list: readonly NavSlotEntry[]) => {
    let top = 0;
    return new Map(list.map((entry) => [entry.key, (top += entry.height) - entry.height]));
  };
  const before = tops(entries);
  return new Map([...tops(after)].map(([name, top]) => [name, top - before.get(name)!]));
}
