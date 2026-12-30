import { normalizeText } from './format';

/** Mots d'une recherche ou d'un dictionnaire, comparés sans accents, sans majuscules et sans pluriel. */

/** Mots de liaison : « photos de chien » se cherche comme « photos chien ». */
const LINK_WORDS = new Set('a au aux avec d dans de des du en et l la le les par pour sur un une'.split(' '));

/** « L’Été, à Nœux » → l, ete, a, noeux. Même règle que `fold` (analysis_search.rs). */
export function foldWords(text: string): string[] {
  return normalizeText(text)
    .replaceAll('œ', 'oe')
    .replaceAll('æ', 'ae')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export const isLinkWord = (word: string) => LINK_WORDS.has(word);

/** « chiens » → chien, « gâteaux » → gateau, « chevaux » → cheval. Le mot est déjà simplifié. */
export function singular(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith('aux') && !word.endsWith('eaux')) return `${word.slice(0, -2)}l`;
  return /[sx]$/.test(word) ? word.slice(0, -1) : word;
}

/** Mots qui comptent, au singulier. */
export const keyWords = (text: string) => foldWords(text).filter((word) => !isLinkWord(word)).map(singular);
