import { keyWords } from './words';

/**
 * Traduction des 1 303 mots que l'analyse de macOS connaît (data/contenus.tsv) : une ligne par mot
 * anglais, puis ses équivalents français, le plus courant d'abord. Sans traduction : mot trop vague.
 */
export interface ContentDictionary {
  /** Mots anglais désignés par une expression française (mots simplifiés, séparés par une espace). */
  exact: ReadonlyMap<string, readonly string[]>;
  /** Mots français de toutes les expressions, pour chercher pendant la frappe. */
  words: ReadonlyMap<string, readonly string[]>;
  /** Nombre de mots de la plus longue expression. */
  longest: number;
  /** Mot anglais → premier équivalent français. */
  names: ReadonlyMap<string, string>;
}

/** Justes mais sans intérêt à afficher : « extérieur », « canidé » à côté de « chien »… On peut quand même les chercher. */
const TOO_VAGUE = new Set(['arthropods', 'canine', 'consumer_electronics', 'container', 'daytime', 'engine_vehicle', 'feline', 'interior_room', 'land', 'light', 'liquid', 'machine', 'mammal', 'outdoor', 'recreation', 'textile']);

export function parseDictionary(tsv: string): ContentDictionary {
  const exact = new Map<string, string[]>();
  const words = new Map<string, string[]>();
  const names = new Map<string, string>();
  let longest = 1;
  const add = (map: Map<string, string[]>, key: string, label: string) => {
    const labels = map.get(key);
    if (!labels) map.set(key, [label]);
    else if (!labels.includes(label)) labels.push(label);
  };
  for (const line of tsv.split('\n')) {
    const [label, french] = line.split('\t');
    if (!label || !french?.trim()) continue;
    const phrases = french.split(',').map((phrase) => phrase.trim());
    names.set(label, phrases[0]);
    for (const phrase of phrases) {
      const parts = keyWords(phrase);
      if (parts.length === 0) continue;
      add(exact, parts.join(' '), label);
      parts.forEach((part) => add(words, part, label));
      longest = Math.max(longest, parts.length);
    }
  }
  return { exact, words, longest, names };
}

let loading: Promise<ContentDictionary> | null = null;

export function loadDictionary(): Promise<ContentDictionary> {
  loading ??= import('../data/contenus.tsv?raw').then(({ default: tsv }) => parseDictionary(tsv));
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

/** Noms français à afficher pour une photo, sans répétition ni mot trop vague. */
export function describeLabels(labels: readonly string[], dictionary: ContentDictionary, max = 10): string[] {
  const names = labels.filter((label) => !TOO_VAGUE.has(label)).flatMap((label) => dictionary.names.get(label) ?? []);
  return [...new Set(names)].slice(0, max);
}
