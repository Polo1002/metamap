import { describe, expect, it } from 'vitest';
import type { NavItemConfig, NavSection } from '../types';
import { navBySection, nearestSlot, placeNav, sameNav, slotShifts, stepNav, type NavSlotEntry } from './navOrder';

const nav: NavItemConfig[] = [
  { id: 'all', section: 'main', visible: true },
  { id: 'places', section: 'main', visible: true },
  { id: 'favorites', section: 'collections', visible: true },
  { id: 'recent', section: 'collections', visible: false },
  { id: 'trash', section: 'bottom', visible: true },
];
const header = (section: NavSection): NavSlotEntry => ({ key: section, section, header: true, height: 30 });
const row = (key: string, section: NavSection): NavSlotEntry => ({ key, section, header: false, height: 40 });
const shown = (list: NavItemConfig[]) =>
  navBySection(list)
    .map((group) => group.items.map((item) => item.id).join(' '))
    .join(' | ');

describe('ordre des onglets', () => {
  it('place un onglet dans sa rubrique ou dans une autre', () => {
    expect(shown(placeNav(nav, 'recent', 'collections', 0))).toBe('all places | recent favorites | trash');
    expect(shown(placeNav(nav, 'trash', 'main', 1))).toBe('all trash places | favorites recent | ');
    // Masqué, il le reste.
    expect(placeNav(nav, 'recent', 'main', 0).find((item) => item.id === 'recent')).toEqual({ id: 'recent', section: 'main', visible: false });
  });

  it('avance d’un cran, puis passe à la rubrique voisine', () => {
    expect(shown(stepNav(nav, 'all', 1))).toBe('places all | favorites recent | trash');
    expect(shown(stepNav(nav, 'places', 1))).toBe('all | places favorites recent | trash');
    expect(shown(stepNav(nav, 'favorites', -1))).toBe('all places favorites | recent | trash');
    // Aux deux bouts, rien ne bouge.
    expect(shown(stepNav(nav, 'all', -1))).toBe(shown(nav));
    expect(shown(stepNav(nav, 'trash', 1))).toBe(shown(nav));
  });

  it('reconnaît un ordre inchangé', () => {
    expect(sameNav(nav, stepNav(stepNav(nav, 'all', 1), 'all', -1))).toBe(true);
    // L'ordre entre deux rubriques ne se voit pas : il ne compte pas.
    expect(sameNav(nav, [nav[4], nav[2], nav[0], nav[3], nav[1]])).toBe(true);
    expect(sameNav(nav, stepNav(nav, 'all', 1))).toBe(false);
    expect(sameNav(nav, nav.map((item) => ({ ...item, visible: true })))).toBe(false);
  });

  it('trouve l’emplacement le plus proche du pointeur', () => {
    // Titre (0-30), deux onglets (30-110), titre (110-140), rubrique vide.
    const entries = [header('main'), row('all', 'main'), row('places', 'main'), header('collections')];
    expect(nearestSlot(entries, -50, 40)).toEqual({ section: 'main', index: 0 });
    expect(nearestSlot(entries, 60, 40)).toEqual({ section: 'main', index: 0 });
    expect(nearestSlot(entries, 85, 40)).toEqual({ section: 'main', index: 1 });
    expect(nearestSlot(entries, 130, 40)).toEqual({ section: 'main', index: 2 });
    expect(nearestSlot(entries, 500, 40)).toEqual({ section: 'collections', index: 0 });
    expect(nearestSlot([], 0, 40)).toBeNull();
  });

  it('écarte les autres pour lui faire place', () => {
    const entries = [header('main'), row('all', 'main'), row('places', 'main'), header('collections'), row('favorites', 'collections')];
    // « all » descend dans Collections, après « favorites » : tout ce qui le suivait remonte d'une ligne.
    expect(Object.fromEntries(slotShifts(entries, 'all', { section: 'collections', index: 1 }))).toEqual({
      main: 0,
      places: -40,
      collections: -40,
      favorites: -40,
      all: 110,
    });
    expect([...slotShifts(entries, 'places', { section: 'main', index: 1 }).values()].every((shift) => shift === 0)).toBe(true);
  });
});
