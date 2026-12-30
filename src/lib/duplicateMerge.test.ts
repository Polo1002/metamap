import { describe, expect, it } from 'vitest';
import type { Album, MediaItem } from '../types';
import { albumsByItem, describeMerge, msOf, planMerge, type CopyDetails, type CopyFacts, type FileDate, type MergeContext } from './duplicateMerge';

const NOW = new Date(2026, 11, 29);
const at = (year: number, month: number, day: number, hour = 12): FileDate => ({ seconds: new Date(year, month - 1, day, hour).getTime() / 1000, nanos: 0 });

const photo = (id: string, extra: Partial<MediaItem> = {}) =>
  ({ id, name: id.split('/').pop(), size: 100, lastModified: 0, date: new Date(2020, 0, 1), hasCaptureDate: false, file: { path: `/Volumes/D/${id}` }, ...extra }) as MediaItem;
const details = (modified: FileDate, created: FileDate | null = modified, marks: Record<string, string> = {}): CopyDetails => ({ modified, created, marks });

function plan(items: MediaItem[], facts: Array<CopyDetails | null>, extra: Partial<MergeContext> = {}, companions: string[][] = []) {
  const known = new Map<string, CopyFacts>(items.map((item, index) => [item.id, { details: facts[index] ?? null, companions: companions[index] ?? [] }]));
  return planMerge({ key: 'k', items }, items[0], { favorites: new Set(), albums: new Map(), places: {}, facts: known, desktop: true, now: NOW, ...extra });
}
const [a, b, c] = [photo('P/a.jpg'), photo('P/b.jpg'), photo('P/c.jpg')];
const day = (date: FileDate | null) => date && new Date(msOf(date)).toLocaleDateString('fr-FR');

describe('dates de la copie gardée', () => {
  it('prend la plus ancienne date plausible, sans les horloges jamais réglées', () => {
    const merged = plan([a, b, c], [details(at(2021, 5, 4)), details(at(1980, 1, 1)), details(at(2015, 8, 12), at(2018, 1, 9))]);
    expect(day(merged.modified)).toBe('12/08/2015');
    expect(day(merged.created)).toBe('12/08/2015');
    expect(merged.conflicts).toEqual([]);
    expect(merged.extras).toEqual([b, c]);
  });

  it('ignore une date du futur, et ne touche à rien si tout est déjà bon ou si tout est faux', () => {
    const good = details(at(2015, 8, 12));
    expect(plan([a, b], [good, details(at(2030, 1, 1))])).toMatchObject({ modified: null, created: null });
    expect(plan([a, b], [good, { ...good, modified: { ...good.modified, nanos: 900_000_000 } }])).toMatchObject({ modified: null, created: null });
    expect(plan([a, b], [details(at(1980, 1, 1)), details(at(2001, 1, 1))])).toMatchObject({ modified: null, created: null });
  });

  it('n’accepte pas une date d’avant la prise de vue', () => {
    const shot = { hasCaptureDate: true, date: new Date(2019, 3, 20, 15) };
    const merged = plan([photo('P/a.jpg', shot), photo('P/b.jpg', shot), photo('P/c.jpg', shot)], [details(at(2022, 1, 5)), details(at(2005, 6, 1)), details(at(2019, 4, 21))]);
    expect(day(merged.modified)).toBe('21/04/2019');
  });

  it('sans date de prise de vue, écoute aussi le nom du fichier', () => {
    const named = photo('P/IMG-20190420-WA0001.jpg');
    expect(day(plan([a, named], [details(at(2022, 1, 5)), details(at(2021, 1, 5))]).modified)).toBe('20/04/2019');
    // Fichier daté du même jour : son heure est plus précise que « midi ».
    const same = plan([a, named], [details(at(2022, 1, 5)), details(at(2019, 4, 20, 18))]);
    expect(msOf(same.modified!)).toBe(msOf(at(2019, 4, 20, 18)));
  });
});

describe('ce que la copie gardée reprend', () => {
  const same = details(at(2020, 1, 1));
  const tags = 'com.apple.metadata:_kMDItemUserTags';
  const comment = 'com.apple.metadata:kMDItemFinderComment';

  it('favori, albums et lieu des autres copies', () => {
    const albums: Album[] = [
      { id: '1', name: 'Bruges', mediaIds: [b.id, c.id] },
      { id: '2', name: 'Déjà', mediaIds: [a.id, b.id] },
    ];
    const merged = plan([a, b, c], [same, same, same], { favorites: new Set([c.id]), albums: albumsByItem(albums), places: { [b.id]: { lat: 51.2, lon: 3.2 } } });
    expect(merged).toMatchObject({ favorite: true, albums: [albums[0]], place: { lat: 51.2, lon: 3.2 }, conflicts: [] });
    expect(describeMerge(merged)).toEqual(['favori', 'album « Bruges »', 'lieu ajouté']);
  });

  it('étiquettes du Finder, sans les notes internes de macOS', () => {
    const merged = plan([a, b], [same, details(at(2020, 1, 1), at(2020, 1, 1), { [tags]: 'x', 'com.apple.quarantine': 'q', 'com.apple.metadata:kMDLabel_abc': 'z' })]);
    expect(merged.marks).toEqual([{ from: b, name: tags }]);
    expect(describeMerge(merged)).toEqual(['étiquettes du Finder']);
  });

  it('signale ce qui se contredit', () => {
    const conflicts = (...args: Parameters<typeof plan>) => plan(...args).conflicts;
    const marked = (name: string, value: string) => details(at(2020, 1, 1), at(2020, 1, 1), { [name]: value });
    expect(conflicts([a, b], [same, same], { places: { [a.id]: { lat: 51.2, lon: 3.2 }, [b.id]: { lat: 48.8, lon: 2.3 } } })).toEqual(['places']);
    expect(conflicts([a, b], [same, same], { places: { [a.id]: { lat: 51.2, lon: 3.2 }, [b.id]: { lat: 51.2001, lon: 3.2 } } })).toEqual([]);
    expect(conflicts([a, b], [marked(comment, '1'), marked(comment, '2')])).toEqual(['marks']);
    expect(conflicts([a, b], [marked('com.apple.metadata:kMDItemWhereFroms', '1'), marked('com.apple.metadata:kMDItemWhereFroms', '2')])).toEqual([]);
    expect(conflicts([a, b], [same, same], {}, [['x'], ['x']])).toEqual([]);
    expect(conflicts([a, b], [same, same], {}, [['x'], ['y']])).toEqual(['companions']);
    expect(conflicts([a, b], [same, null])).toEqual(['unreadable']);
  });

  it('version web : ni dates ni étiquettes, et rien d’illisible', () => {
    expect(plan([a, b], [], { desktop: false, favorites: new Set([b.id]) })).toMatchObject({ favorite: true, modified: null, conflicts: [] });
  });
});
