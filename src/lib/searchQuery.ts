import type { ContentDictionary } from './contentDictionary';
import { normalizeText } from './format';
import { foldWords, isLinkWord, singular } from './words';

/**
 * Une recherche, découpée en demandes : un élément est trouvé s'il répond à toutes.
 * « coucher de soleil Nice 2024 » donne trois demandes : coucher de soleil, Nice et 2024.
 */
export interface Need {
  /** Identifie la demande dans les réponses de l'analyse. */
  key: string;
  /** À trouver dans les informations du fichier : nom, dossier, mois, appareil… */
  words: string[];
  /** Étiquettes de l'analyse qui y répondent (en anglais). */
  labels: string[];
  /** À trouver dans le texte lu sur la photo. */
  text: string;
  /** Photos avec un code QR ou un code-barres. */
  codes: boolean;
  /** Le mot entier : « chat » ne doit pas trouver « château » sur un panneau. */
  whole: boolean;
}

/** Expressions qui demandent les photos avec un code (mots simplifiés, au singulier). */
const CODE_PHRASES = new Set(['qr', 'qr code', 'code qr', 'qrcode', 'code barre', 'flashcode']);

/** Lettres à taper avant de proposer les contenus dont le nom commence ainsi. */
const MIN_PREFIX = 3;

interface Token {
  raw: string;
  /** Mots qui comptent, au singulier ; vide pour un mot de liaison ou un signe seul. */
  parts: string[];
}

function tokenize(query: string): Token[] {
  const tokens = normalizeText(query)
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => ({ raw, parts: foldWords(raw).filter((word) => !isLinkWord(word)).map(singular) }));
  const useful = tokens.filter((token) => token.parts.length > 0);
  // « la » seul : on le cherche quand même.
  return useful.length > 0 ? useful : tokens;
}

/** « d'écran » se cherche comme « ecran » : l'apostrophe varie d'un fichier à l'autre. */
const ownWords = ({ raw }: Token) => (/['’]/.test(raw) ? foldWords(raw).filter((word) => !isLinkWord(word)) : [raw]);

function labelsStartingWith(start: string, dictionary: ContentDictionary): string[] {
  const labels = new Set<string>();
  for (const [word, names] of dictionary.words) if (word.startsWith(start)) names.forEach((name) => labels.add(name));
  return [...labels];
}

/** `dictionary` : null dans la version web, qui n'analyse pas les photos. */
export function parseQuery(query: string, dictionary: ContentDictionary | null): Need[] {
  const tokens = tokenize(query);
  const needs: Need[] = [];
  let at = 0;
  while (at < tokens.length) {
    // La plus longue expression connue d'abord : « feu d'artifice » avant « feu ».
    let length = 1;
    let labels: readonly string[] | undefined;
    let codes = false;
    if (dictionary) {
      for (length = Math.min(dictionary.longest, tokens.length - at); length >= 1; length--) {
        const phrase = tokens.slice(at, at + length).flatMap((token) => token.parts).join(' ');
        codes = CODE_PHRASES.has(phrase);
        labels = dictionary.exact.get(phrase) ?? (codes ? [] : undefined);
        if (labels) break;
      }
      length = Math.max(length, 1);
    }
    const group = tokens.slice(at, at + length);
    const whole = labels !== undefined;
    const [part, ...others] = group[0].parts;
    if (!labels && dictionary && part && others.length === 0 && part.length >= MIN_PREFIX) labels = labelsStartingWith(part, dictionary);
    const text = group.map((token) => token.raw).join(' ');
    needs.push({ key: text, words: group.flatMap(ownWords), labels: [...(labels ?? [])], codes, text: whole && length === 1 ? group[0].parts.join(' ') : text, whole });
    at += length;
  }
  return needs;
}
