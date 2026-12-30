import { renamePrefix } from './linkedFolders';
import { isExcluded, isUnder, rootOf } from './paths';
import { isStringArray } from './storage';

/**
 * Ce que l'utilisateur a décidé pour certains dossiers (chemins dans la bibliothèque) : doublons à ne
 * pas chercher, copies à garder en premier, photos à ne pas analyser, ordre de l'analyse. Une règle vaut
 * aussi pour les sous-dossiers.
 */
export interface FolderRules {
  /** Dossiers où l'on ne cherche pas de doublons. */
  ignored: string[];
  /** Dossiers prioritaires, le premier l'emporte : leur copie est gardée, les autres partent. */
  preferred: string[];
  /** Dossiers que l'analyse ne regarde pas. */
  unanalysed: string[];
  /** Dossiers racines à analyser d'abord, dans l'ordre. */
  analysisOrder: string[];
}

export const NO_RULES: FolderRules = { ignored: [], preferred: [], unanalysed: [], analysisOrder: [] };
const KEYS = Object.keys(NO_RULES) as Array<keyof FolderRules>;

export function validateRules(value: unknown): FolderRules | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const stored = value as Record<string, unknown>;
  return Object.fromEntries(KEYS.map((key) => [key, [...new Set(isStringArray(stored[key]) ?? [])]])) as unknown as FolderRules;
}

/** Dossier renommé ou absorbé par un autre : ses règles le suivent. */
export const renameRules = (rules: FolderRules, from: string, to: string): FolderRules =>
  Object.fromEntries(KEYS.map((key) => [key, [...new Set(rules[key].map((dir) => renamePrefix(dir, from, to)))]])) as unknown as FolderRules;

export type DuplicateRule = 'normal' | 'preferred' | 'ignored';

/** Règle posée sur ce dossier lui-même, ou, à défaut, sur le plus proche dossier qui le contient. */
export function duplicateRuleOf(dir: string, { ignored, preferred }: FolderRules): { rule: DuplicateRule; inherited: boolean } {
  if (isExcluded(dir, ignored)) return { rule: 'ignored', inherited: !ignored.includes(dir) };
  if (isExcluded(dir, preferred)) return { rule: 'preferred', inherited: !preferred.includes(dir) };
  return { rule: 'normal', inherited: false };
}

const without = (list: readonly string[], dir: string) => list.filter((entry) => entry !== dir);

export function withDuplicateRule(rules: FolderRules, dir: string, rule: DuplicateRule): FolderRules {
  return {
    ...rules,
    ignored: rule === 'ignored' ? [...rules.ignored.filter((entry) => !isUnder(entry, dir)), dir] : without(rules.ignored, dir),
    preferred: rule === 'preferred' ? [...without(rules.preferred, dir), dir] : without(rules.preferred, dir),
  };
}

export function withAnalysis(rules: FolderRules, dir: string, analysed: boolean): FolderRules {
  return { ...rules, unanalysed: analysed ? without(rules.unanalysed, dir) : [...rules.unanalysed.filter((entry) => !isUnder(entry, dir)), dir] };
}

/** Rang d'un fichier parmi les dossiers prioritaires : 0 pour le premier, Infinity s'il n'est dans aucun. */
export function preferredRank(id: string, preferred: readonly string[]): number {
  const index = preferred.findIndex((dir) => isUnder(id, dir));
  return index === -1 ? Infinity : index;
}

/** Dossiers racines dans l'ordre d'analyse : ceux que l'utilisateur a placés, puis les autres. */
export function orderedRoots(roots: readonly string[], order: readonly string[]): string[] {
  const known = new Set(roots);
  const placed = order.filter((root) => known.has(root));
  return [...placed, ...roots.filter((root) => !placed.includes(root))];
}

/** Rang d'analyse d'un fichier, d'après son dossier racine. */
export function analysisRank(id: string, order: readonly string[]): number {
  const index = order.indexOf(rootOf(id));
  return index === -1 ? order.length : index;
}
