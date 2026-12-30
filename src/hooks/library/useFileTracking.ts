import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { ToastInput } from '../../components/ui/Toaster';
import { identifyItems } from '../../lib/fileIdentity';
import {
  candidatesFor,
  changeOf,
  fingerprintOf,
  isCurrent,
  matchLostFiles,
  wasRead,
  type Fingerprint,
  type Fingerprints,
  type LostFile,
  type ReadDir,
} from '../../lib/fileTracking';
import { formatCount } from '../../lib/format';
import type { LinkedFolder } from '../../lib/linkedFolders';
import { isUnder } from '../../lib/paths';
import { folderGone, isDesktopApp } from '../../platform/desktop';
import type { MediaItem } from '../../types';

/**
 * Favoris, albums et lieux ajoutés suivent leurs fichiers déplacés ou renommés hors de MetaMap (Finder,
 * autre application). Rien ne tourne en arrière-plan : après chaque lecture des dossiers, les fichiers
 * rangés qui ne sont plus à leur place sont cherchés ailleurs dans la bibliothèque, d'après l'empreinte
 * gardée quand ils y étaient. Un fichier dont le disque est débranché n'est jamais cherché ailleurs.
 */

/** Après un ajout aux favoris ou à un album, l'empreinte est calculée au calme. */
const SETTLE_MS = 1500;
/** Les empreintes sont enregistrées au fur et à mesure : un grand album peut prendre plusieurs minutes. */
const SAVE_EVERY = 100;

interface FileTrackingOptions {
  notifyRef: RefObject<(toast: ToastInput) => void>;
  itemsRef: RefObject<MediaItem[]>;
  foldersRef: RefObject<LinkedFolder[]>;
  missingRef: RefObject<ReadonlyMap<string, string>>;
  /** Un dossier est en cours de lecture ou de rangement : la bibliothèque n'est pas à jour. */
  busyRef: RefObject<boolean>;
  tracked: ReadonlySet<string>;
  /** Fichiers à la corbeille ou masqués : ils ne suivent rien, et rien ne les rejoint. */
  discarded: ReadonlySet<string>;
  fingerprints: Fingerprints;
  saveFingerprints: (prints: ReadonlyMap<string, Fingerprint>, wanted: ReadonlySet<string>) => void;
  relink: (links: ReadonlyMap<string, string>, prints: ReadonlyMap<string, Fingerprint>) => void;
}

export function useFileTracking(options: FileTrackingOptions) {
  const { notifyRef, itemsRef, foldersRef, missingRef, busyRef, tracked, discarded, fingerprints, saveFingerprints, relink } = options;
  const currentRef = useRef({ tracked, discarded, fingerprints });
  useEffect(() => {
    currentRef.current = { tracked, discarded, fingerprints };
  }, [tracked, discarded, fingerprints]);

  /** Dossiers lus en entier pendant cette session. */
  const readRef = useRef(new Map<string, ReadDir>());
  /** Dossiers ajoutés depuis la dernière recherche. */
  const addedRef = useRef<string[]>([]);

  /** Fichiers rangés qui ne sont plus à leur place, et où les chercher. */
  const findAbsent = useCallback(
    async (present: ReadonlySet<string>, added: readonly string[]): Promise<LostFile[]> => {
      const current = currentRef.current;
      const gone = new Set<string>();
      for (const folder of foldersRef.current) {
        if (missingRef.current.get(folder.path) === 'missing' && (await folderGone(folder.path).catch(() => false))) gone.add(folder.label);
      }
      const lost: LostFile[] = [];
      for (const id of current.tracked) {
        const print = current.fingerprints[id];
        if (!print || present.has(id) || current.discarded.has(id)) continue;
        if (wasRead(id, readRef.current)) lost.push({ id, print });
        else if (isDesktopApp) {
          const folder = foldersRef.current.find(({ label }) => isUnder(id, label));
          // Dossier renommé dans le Finder, ou retiré de MetaMap : ses fichiers sont peut-être dans un
          // dossier qu'on vient d'ajouter.
          if (folder && gone.has(folder.label)) lost.push({ id, print });
          else if (!folder && added.length > 0) lost.push({ id, print, within: added });
        }
      }
      return lost;
    },
    [foldersRef, missingRef],
  );

  const pass = useCallback(async () => {
    const stop = () => busyRef.current;
    if (stop()) return;
    const { tracked: wanted, fingerprints: prints, discarded: out } = currentRef.current;
    const added = addedRef.current;
    const byId = new Map(itemsRef.current.map((item) => [item.id, item]));

    // Fichiers à leur place : empreinte des nouveaux, et de ceux qui ont changé.
    const fresh = new Map<string, Fingerprint>();
    const replaced: LostFile[] = [];
    const unsure = new Map<string, Fingerprint>();
    const save = () => {
      // Un fichier a pu être renommé ou retiré des favoris pendant le calcul.
      const now = currentRef.current.tracked;
      saveFingerprints(new Map([...fresh].filter(([id]) => now.has(id))), now);
    };
    const toRead = [...wanted].flatMap((id) => byId.get(id) ?? []).filter((item) => !isCurrent(prints[item.id], item));
    for (let start = 0; start < toRead.length && !stop(); start += SAVE_EVERY) {
      const part = toRead.slice(start, start + SAVE_EVERY);
      const read = await identifyItems(part, stop);
      for (const item of part) {
        const hash = read.get(item.id);
        if (!hash) continue;
        const previous = prints[item.id];
        const change = !previous || previous.hash === hash ? 'same' : changeOf(previous, item);
        if (change === 'same') fresh.set(item.id, fingerprintOf(item, hash));
        else {
          if (!out.has(item.id)) replaced.push({ id: item.id, print: previous });
          if (change === 'unsure') unsure.set(item.id, fingerprintOf(item, hash));
        }
      }
      if (start + SAVE_EVERY < toRead.length && fresh.size > 0) save();
    }

    const absent = await findAbsent(new Set(byId.keys()), added);
    const lost = [...replaced, ...absent];
    const candidates = candidatesFor(lost, itemsRef.current).filter((item) => !out.has(item.id));
    const hashes = await identifyItems(candidates, stop);
    if (stop()) {
      // La bibliothèque change : la recherche reprendra après cette lecture.
      save();
      return;
    }
    addedRef.current = addedRef.current.filter((dir) => !added.includes(dir));
    const links = matchLostFiles(lost, candidates, hashes, wanted);
    // Un dossier a pu être relu entre-temps : le fichier est revenu, ou sa nouvelle place a encore changé.
    const present = new Set(itemsRef.current.map((item) => item.id));
    for (const { id } of absent) if (present.has(id)) links.delete(id);
    for (const [from, to] of links) if (!present.has(to)) links.delete(from);
    for (const [id, print] of unsure) if (!links.has(id)) fresh.set(id, print);
    if (fresh.size > 0 || Object.keys(prints).some((id) => !wanted.has(id))) save();
    if (links.size === 0) return;

    const found = new Map(candidates.map((item) => [item.id, item]));
    relink(links, new Map([...links.values()].map((id) => [id, fingerprintOf(found.get(id)!, hashes.get(id)!)])));
    notifyRef.current({
      tone: 'success',
      title: `${formatCount(links.size, 'fichier déplacé retrouvé', 'fichiers déplacés retrouvés')}`,
      description: links.size === 1 ? 'Ses favoris, albums et lieux ajoutés l’ont suivi.' : 'Leurs favoris, albums et lieux ajoutés les ont suivis.',
    });
  }, [busyRef, findAbsent, itemsRef, notifyRef, relink, saveFingerprints]);

  const workingRef = useRef(false);
  const againRef = useRef(false);
  /** Une recherche à la fois ; une demande arrivée entre-temps en relance une autre. */
  const track = useCallback(async () => {
    if (workingRef.current) {
      againRef.current = true;
      return;
    }
    workingRef.current = true;
    try {
      do {
        againRef.current = false;
        await pass();
      } while (againRef.current);
    } catch (error) {
      console.warn('Suivi des fichiers rangés impossible', error);
    } finally {
      workingRef.current = false;
    }
  }, [pass]);

  useEffect(() => {
    const timer = setTimeout(() => void track(), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [tracked, track]);

  const noteRead = useCallback((dir: string, read: ReadDir) => void readRef.current.set(dir, read), []);
  const noteAdded = useCallback((dir: string) => void addedRef.current.push(dir), []);
  /** Dossier retiré, ou qui n'a pas pu être relu : on ne sait plus ce qu'il contient. */
  const forgetRead = useCallback((dir: string) => {
    for (const known of readRef.current.keys()) if (isUnder(known, dir)) readRef.current.delete(known);
    addedRef.current = addedRef.current.filter((added) => !isUnder(added, dir));
  }, []);

  return { track, noteRead, noteAdded, forgetRead };
}
