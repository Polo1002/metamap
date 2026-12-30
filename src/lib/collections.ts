import type { AnalysisQuery } from '../platform/desktop';

/**
 * Collections automatiques de la page Explorer, tirées de l'analyse des photos. Seules les
 * étiquettes les plus sûres comptent : mieux vaut une photo oubliée qu'une photo mal rangée.
 */
export interface Collection {
  id: string;
  name: string;
  group: CollectionGroup;
  query: AnalysisQuery;
}

export const COLLECTION_GROUPS = ['Nature', 'Animaux', 'Moments', 'Sorties', 'Papiers'] as const;
export type CollectionGroup = (typeof COLLECTION_GROUPS)[number];

/** Une ou deux photos isolées sont souvent des erreurs : la collection n'est pas montrée. */
const MIN_ITEMS = 3;

const shows = (id: string, group: CollectionGroup, name: string, labels: string): Collection => ({ id, name, group, query: { labels: labels.split(' '), sure: true } });

export const COLLECTIONS: readonly Collection[] = [
  shows('mer', 'Nature', 'Plage et mer', 'beach ocean shore sandcastle surfing snorkeling coral_reef sunbathing'),
  shows('montagne', 'Nature', 'Montagne', 'mountain canyon glacier volcano chairlift cableway'),
  shows('neige', 'Nature', 'Neige', 'snow blizzard snowman snowball skiing sledding snowboarding igloo'),
  shows('eau', 'Nature', 'Lacs et rivières', 'lake river waterfall creek waterways'),
  shows('foret', 'Nature', 'Forêt', 'forest jungle'),
  shows('fleurs', 'Nature', 'Fleurs', 'flower blossom bouquet flower_arrangement'),
  shows('soleil', 'Nature', 'Couchers de soleil', 'sunset_sunrise'),
  shows('nuit', 'Nature', 'Ciel de nuit', 'night_sky moon aurora'),
  shows('chiens', 'Animaux', 'Chiens', 'dog'),
  shows('chats', 'Animaux', 'Chats', 'cat adult_cat kitten'),
  shows('oiseaux', 'Animaux', 'Oiseaux', 'bird'),
  shows('animaux', 'Animaux', 'Tous les animaux', 'animal'),
  { id: 'portraits', name: 'Portraits', group: 'Moments', query: { faces: { min: 1, max: 2, area: 0.05 } } },
  { id: 'groupes', name: 'Photos de groupe', group: 'Moments', query: { faces: { min: 5, max: 1000, area: 0 } } },
  shows('fetes', 'Moments', 'Fêtes et anniversaires', 'birthday_cake celebration christmas_tree christmas_decoration santa_claus fireworks jack_o_lantern easter_egg carnival parade'),
  shows('mariages', 'Moments', 'Mariages', 'wedding bride groom wedding_dress wedding_cake'),
  shows('repas', 'Moments', 'Repas', 'food'),
  shows('desserts', 'Moments', 'Gâteaux et desserts', 'dessert cake pastry ice_cream'),
  shows('villes', 'Sorties', 'Villes', 'cityscape skyscraper street crosswalk alley'),
  shows('monuments', 'Sorties', 'Monuments', 'monument castle ruins megalith pyramid statue obelisk belltower dome stained_glass museum'),
  shows('spectacles', 'Sorties', 'Concerts et spectacles', 'concert performance circus theater orchestra ballet'),
  shows('sport', 'Sorties', 'Sport', 'sport'),
  shows('voitures', 'Sorties', 'Voitures et motos', 'automobile car motorcycle sportscar'),
  shows('voyages', 'Sorties', 'Avions, trains et bateaux', 'aircraft airplane airport helicopter train train_real train_station watercraft boat sailboat'),
  shows('documents', 'Papiers', 'Documents', 'document printed_page handwriting newspaper whiteboard diagram'),
  shows('tickets', 'Papiers', 'Tickets et reçus', 'receipt ticket coupon checkbook'),
  { id: 'codes', name: 'QR codes et codes-barres', group: 'Papiers', query: { codes: true } },
];

export interface FilledCollection<Item> {
  collection: Collection;
  items: Item[];
  /** Photo montrée sur la carte. */
  cover: Item;
}

/**
 * Collections à montrer. `answers` : pour chacune, les chemins trouvés, du plus beau au moins beau ;
 * `find` : l'élément affiché à ce chemin (rien pour une photo masquée, à la corbeille ou retirée).
 */
export function fillCollections<Item>(answers: ReadonlyArray<readonly string[]>, find: (path: string) => Item | undefined): FilledCollection<Item>[] {
  const covers = new Set<Item>();
  return COLLECTIONS.flatMap((collection, index) => {
    const items = (answers[index] ?? []).flatMap((path) => find(path) ?? []);
    if (items.length < MIN_ITEMS) return [];
    // La même belle photo ne sert pas à deux cartes.
    const cover = items.find((item) => !covers.has(item)) ?? items[0];
    covers.add(cover);
    return [{ collection, items, cover }];
  });
}
