import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

/**
 * Données enregistrées (favoris, albums, corbeille, dossiers, réglages, noms de lieux).
 *
 * - Version web : stockage du navigateur (localStorage), une entrée par clé.
 * - Application Mac : un fichier du dossier de l'application, géré par la partie Rust
 *   (`src-tauri/src/library.rs`), avec une sauvegarde par jour. Les valeurs sont gardées en
 *   mémoire pour une lecture immédiate ; chaque changement est envoyé aussitôt.
 *
 * Au premier lancement de l'application avec le fichier, les données de l'ancien stockage du
 * navigateur y sont reprises ; l'ancien stockage n'est pas effacé, une marque évite seulement
 * de le reprendre une seconde fois.
 */

const PREFIX = 'metamap_';
/** Marque laissée dans le stockage du navigateur une fois ses données reprises dans le fichier. */
const MOVED_KEY = `${PREFIX}storage`;
/** Message à afficher au prochain démarrage (après une restauration ou un import). */
const NOTICE_KEY = `${PREFIX}notice`;

export const BACKUP_FORMAT = 'metamap-library';
export const BACKUP_VERSION = 1;

export interface StorageNotice {
  title: string;
  description?: string;
  tone: 'info' | 'success' | 'error';
  /** Reste affiché jusqu'à ce qu'on le ferme. */
  persistent?: boolean;
}

/** Fichier de l'application Mac (voir `platform/desktop.ts`). */
export interface FileBackend {
  load: () => Promise<{
    values: Record<string, string>;
    report: { found: boolean; recoveredFrom: string | null; damagedCopy: string | null };
  }>;
  set: (key: string, json: string) => Promise<void>;
  setMany: (values: Record<string, string>) => Promise<void>;
  onError: (handler: (message: string) => void) => () => void;
}

let fileBackend: FileBackend | null = null;
/** Application Mac : valeurs en mémoire, en texte JSON. */
const fileValues = new Map<string, string>();
/** Pendant une restauration ou un import, plus rien n'est enregistré. */
let frozen = false;
const changedWhileFrozen = new Set<string>();
const notices: StorageNotice[] = [];
const errorListeners = new Set<(message: string) => void>();

function reportError(message: string) {
  console.warn(message);
  for (const listener of errorListeners) listener(message);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Valeurs du stockage du navigateur (clés sans préfixe), en texte JSON. */
export function browserValues(): Record<string, string> {
  const values: Record<string, string> = {};
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(PREFIX) || key === MOVED_KEY || key === NOTICE_KEY) continue;
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      try {
        JSON.parse(raw);
        values[key.slice(PREFIX.length)] = raw;
      } catch {
        // Entrée illisible : ignorée.
      }
    }
  } catch {
    // Stockage inaccessible.
  }
  return values;
}

/**
 * À appeler avant le premier affichage. Sans `backend` (version web), rien à faire.
 * En cas d'échec du fichier, l'application continue avec l'ancien stockage et le signale.
 */
export async function initStorage(backend: FileBackend | null): Promise<void> {
  takeStoredNotice();
  if (!backend) return;
  try {
    const { values, report } = await backend.load();
    fileValues.clear();
    for (const [key, json] of Object.entries(values)) fileValues.set(key, json);

    if (report.recoveredFrom) {
      notices.push({
        tone: 'info',
        persistent: true,
        title: 'Bibliothèque reprise depuis une sauvegarde',
        description: report.damagedCopy
          ? `Le fichier était illisible : il est gardé à côté sous le nom « ${report.damagedCopy} ». Sauvegarde reprise : « ${report.recoveredFrom} ».`
          : `Le fichier manquait. Sauvegarde reprise : « ${report.recoveredFrom} ».`,
      });
    } else if (report.damagedCopy) {
      notices.push({
        tone: 'error',
        persistent: true,
        title: 'Fichier de la bibliothèque illisible',
        description: `Il est gardé à côté sous le nom « ${report.damagedCopy} ». Aucune sauvegarde n’a pu être reprise.`,
      });
    }

    if (!report.found && localStorage.getItem(MOVED_KEY) === null) {
      const previous = browserValues();
      if (Object.keys(previous).length > 0) {
        await backend.setMany(previous);
        for (const [key, json] of Object.entries(previous)) fileValues.set(key, json);
      }
      localStorage.setItem(MOVED_KEY, 'file');
    }

    fileBackend = backend;
    backend.onError(reportError);
  } catch (error) {
    fileBackend = null;
    fileValues.clear();
    notices.push({
      tone: 'error',
      persistent: true,
      title: 'Fichier de la bibliothèque inutilisable',
      description: `Vos données restent dans l’ancien stockage pour cette session. Cause : ${errorText(error)}`,
    });
  }
}

/** Les données sont-elles dans le fichier de l'application (et non le stockage du navigateur) ? */
export const usesFile = () => fileBackend !== null;

/** Messages du démarrage, à afficher une seule fois. */
export function takeStartupNotices(): StorageNotice[] {
  return notices.splice(0);
}

function takeStoredNotice() {
  try {
    const raw = sessionStorage.getItem(NOTICE_KEY);
    if (raw === null) return;
    sessionStorage.removeItem(NOTICE_KEY);
    const notice = JSON.parse(raw) as StorageNotice;
    if (typeof notice?.title === 'string') notices.push(notice);
  } catch {
    // Rien à afficher.
  }
}

/** Message à montrer après le rechargement de la page. */
export function setNoticeAfterReload(notice: StorageNotice) {
  try {
    sessionStorage.setItem(NOTICE_KEY, JSON.stringify(notice));
  } catch {
    // Le message ne sera pas affiché.
  }
}

/** Erreurs d'enregistrement (disque plein, droits…). */
export function onStorageError(listener: (message: string) => void): () => void {
  errorListeners.add(listener);
  return () => errorListeners.delete(listener);
}

/** Arrête les enregistrements avant de remplacer les données puis de recharger la page. */
export function freezeStorage() {
  frozen = true;
}

/** Reprend les enregistrements (remplacement annulé ou échoué) et envoie ce qui a changé entre-temps. */
export function unfreezeStorage() {
  frozen = false;
  const keys = [...changedWhileFrozen];
  changedWhileFrozen.clear();
  for (const key of keys) {
    const json = fileValues.get(key);
    if (fileBackend && json !== undefined) send(key, json);
  }
}

/** Enregistrements envoyés à l'application, pas encore confirmés ; chacun dit s'il a réussi. */
const sending = new Set<Promise<boolean>>();

function send(key: string, json: string) {
  if (!fileBackend) return;
  const sent = fileBackend.set(key, json).then(
    () => true,
    (error: unknown) => {
      reportError(`Impossible d’enregistrer « ${key} » : ${errorText(error)}`);
      return false;
    },
  );
  sending.add(sent);
  void sent.then(() => sending.delete(sent));
}

/** Attend que tout ce qui a été envoyé soit dans le fichier de l'application ; faux si l'un a échoué. */
export async function storageSaved(): Promise<boolean> {
  return (await Promise.all(sending)).every(Boolean);
}

function readRaw(key: string): string | null {
  if (fileBackend) return fileValues.get(key) ?? null;
  try {
    return localStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

/** Lit une valeur enregistrée ; renvoie `fallback` si elle est absente, illisible ou refusée par `validate`. */
export function readStored<T>(key: string, fallback: T, validate?: (value: unknown) => T | undefined): T {
  try {
    const raw = readRaw(key);
    if (raw === null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!validate) return parsed as T;
    return validate(parsed) ?? fallback;
  } catch {
    return fallback;
  }
}

/** Écrit une valeur ; une erreur (quota dépassé, disque plein) n'interrompt jamais l'application. */
export function writeStored(key: string, value: unknown): boolean {
  const json = JSON.stringify(value);
  if (json === undefined) return false;
  if (fileBackend) {
    if (fileValues.get(key) === json) return true;
    fileValues.set(key, json);
    if (frozen) changedWhileFrozen.add(key);
    else send(key, json);
    return true;
  }
  if (frozen) return true;
  try {
    localStorage.setItem(PREFIX + key, json);
    return true;
  } catch (error) {
    console.warn(`Impossible d'enregistrer « ${key} »`, error);
    return false;
  }
}

/** État React enregistré automatiquement. */
export function usePersistentState<T>(key: string, initial: () => T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(initial);

  useEffect(() => {
    writeStored(key, value);
  }, [key, value]);

  return [value, setValue];
}

export const isStringArray = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? value : undefined;

// ---------------------------------------------------------------------------
// Fichiers de sauvegarde (même format dans la version web et dans l'application Mac)
// ---------------------------------------------------------------------------

/** Contenu d'un fichier de sauvegarde ; les valeurs sont des textes JSON recopiés tels quels. */
export function serializeBackup(values: Record<string, string>, savedAt: number): string {
  const entries = Object.entries(values)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, json]) => `${JSON.stringify(key)}:${json}`);
  return `{"format":"${BACKUP_FORMAT}","version":${BACKUP_VERSION},"savedAt":${savedAt},"data":{${entries.join(',')}}}\n`;
}

/** Lit un fichier de sauvegarde ; une erreur explique pourquoi il est refusé. */
export function parseBackup(text: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Ce fichier est illisible.');
  }
  const backup = parsed as { format?: unknown; version?: unknown; data?: unknown } | null;
  if (typeof backup !== 'object' || backup === null || backup.format !== BACKUP_FORMAT) {
    throw new Error('Ce fichier n’est pas une sauvegarde de MetaMap.');
  }
  if (typeof backup.version === 'number' && backup.version > BACKUP_VERSION) {
    throw new Error('Cette sauvegarde vient d’une version plus récente de MetaMap.');
  }
  if (typeof backup.data !== 'object' || backup.data === null || Array.isArray(backup.data)) {
    throw new Error('Cette sauvegarde ne contient pas de données.');
  }
  return Object.fromEntries(Object.entries(backup.data).map(([key, value]) => [key, JSON.stringify(value)]));
}

/** Version web : sauvegarde des données du navigateur. */
export function browserBackup(): string {
  return serializeBackup(browserValues(), Date.now());
}

/** Version web : remplace les données du navigateur par celles d'une sauvegarde (puis recharger la page). */
export function replaceBrowserValues(values: Record<string, string>) {
  freezeStorage();
  for (const key of Object.keys(browserValues())) localStorage.removeItem(PREFIX + key);
  for (const [key, json] of Object.entries(values)) localStorage.setItem(PREFIX + key, json);
}
