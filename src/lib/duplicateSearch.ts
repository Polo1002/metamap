import type { MediaItem } from '../types';
import { describeCopies, folderNames, identifyFiles, isDesktopApp } from '../platform/desktop';
import { companionsIn } from './copyGroups';
import type { CopyFacts } from './duplicateMerge';
import { groupByFingerprint, sameSizeCandidates, type DuplicateGroup } from './duplicates';
import { identifyItems, READ_WHOLE } from './fileIdentity';
import { fingerprintItems } from './fingerprint';
import { familyOf } from './organize/fileNames';
import { basename, dirname } from './paths';

/**
 * Recherche des doublons, par petits lots : les groupes s'affichent au fur et à mesure, ceux qui font
 * perdre le plus de place d'abord, et un arrêt garde ce qui est trouvé.
 *
 * Application Mac : les gros fichiers sont reconnus par morceaux, ce qui évite de lire des centaines de
 * gigaoctets de vidéos ; ils sont comparés en entier au moment de mettre une copie à la corbeille.
 * Version web : comparés en entier dès la recherche.
 */

const CHUNK = 32;
const CONCURRENCY = 2;

/** Ce qui est rangé à côté de chaque copie, relu une seule fois par recherche. */
const factsByState = new Map<string, CopyFacts>();
const stateOf = (item: MediaItem) => `${item.file.path ?? item.id}\n${item.size}\n${item.lastModified}`;

/** À la demande de l'utilisateur : étiquettes et fichiers d'informations ont pu changer dans le Finder. */
export const forgetFacts = () => factsByState.clear();

/** Fichiers d'informations de chaque dossier, listé une seule fois par recherche. */
type Companions = Map<string, Promise<Map<string, string[]>>>;

async function gatherFacts(items: readonly MediaItem[], companions: Companions, signal: AbortSignal): Promise<Map<string, CopyFacts>> {
  const facts = new Map<string, CopyFacts>();
  if (!isDesktopApp) return facts;
  const pending = items.filter((item) => {
    const known = factsByState.get(stateOf(item));
    if (known) facts.set(item.id, known);
    return !known && item.file.path !== null;
  });
  if (pending.length === 0) return facts;

  const paths = pending.map((item) => item.file.path!);
  const details = await describeCopies(paths);
  if (signal.aborted) return facts;
  const beside = await Promise.all(
    paths.map(async (path) => {
      const dir = dirname(path);
      if (!companions.has(dir)) companions.set(dir, folderNames([dir]).then(([names]) => companionsIn(names ?? [])));
      const names = (await companions.get(dir)!).get(familyOf(basename(path))) ?? [];
      return names.map((name) => `${dir}/${name}`);
    }),
  );
  const found = [...new Set(beside.flat())];
  const prints = found.length > 0 ? await identifyFiles(found, true) : [];
  // Illisible : son chemin sert d'empreinte, il ne sera donc jamais tenu pour une copie d'un autre.
  const printOf = new Map(found.map((path, index) => [path, prints[index] ?? path]));
  pending.forEach((item, index) => {
    const fact: CopyFacts = { details: details[index] ?? null, companions: beside[index].map((path) => printOf.get(path)!) };
    if (fact.details) factsByState.set(stateOf(item), fact);
    facts.set(item.id, fact);
  });
  return facts;
}

export interface DuplicateSearch {
  signal: AbortSignal;
  /** Fichiers comparés, sur le nombre à comparer. */
  onProgress: (done: number, total: number) => void;
  onFound: (groups: DuplicateGroup[], facts: ReadonlyMap<string, CopyFacts>) => void;
}

export async function searchDuplicates(items: readonly MediaItem[], { signal, onProgress, onFound }: DuplicateSearch): Promise<void> {
  const candidates = sameSizeCandidates(items).sort((a, b) => b[0].size * (b.length - 1) - a[0].size * (a.length - 1));
  const total = candidates.reduce((sum, group) => sum + group.length, 0);
  const chunks: MediaItem[][][] = [];
  let size = Infinity;
  for (const group of candidates) {
    if (size >= CHUNK) {
      chunks.push([]);
      size = 0;
    }
    chunks.at(-1)!.push(group);
    size += group.length;
  }

  const companions: Companions = new Map();
  let done = 0;
  let cursor = 0;
  onProgress(0, total);
  const worker = async () => {
    while (!signal.aborted && cursor < chunks.length) {
      const chunk = chunks[cursor++];
      const files = chunk.flat();
      const prints = new Map<string, string | null>(await identifyItems(files, () => signal.aborted, true));
      let groups = groupByFingerprint(chunk, prints);
      if (!isDesktopApp) {
        const large = groups.filter((group) => group.items[0].size > READ_WHOLE);
        if (large.length > 0) {
          const whole = await fingerprintItems(large.flatMap((group) => group.items), signal);
          groups = [...groups.filter((group) => !large.includes(group)), ...groupByFingerprint(large.map((group) => group.items), whole)];
        }
      }
      if (signal.aborted) return;
      if (groups.length > 0) {
        const facts = await gatherFacts(groups.flatMap((group) => group.items), companions, signal);
        if (signal.aborted) return;
        onFound(groups, facts);
      }
      done += files.length;
      onProgress(done, total);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, worker));
}
