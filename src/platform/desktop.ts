import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener';
import type { AnalysisPace } from '../types';
import { MEDIA_EXTENSIONS } from '../lib/files';
import { mimeTypeOf, type MediaFile } from '../lib/mediaFile';
import type { CopyDetails, FileDate } from '../lib/duplicateMerge';
import type { PlannedFile } from '../lib/organize/plan';
import type { FolderListing } from '../lib/organize/reserved';
import { basename } from '../lib/paths';
import type { FileBackend } from '../lib/storage';

/**
 * Fonctions propres à l'application Mac (Tauri). Dans la version web, `isDesktopApp` vaut false et
 * rien d'autre de ce module n'est appelé.
 */
export const isDesktopApp = isTauri();

export interface ScannedFile {
  rel: string;
  size: number;
  modified: number;
}

export interface ScanResult {
  /** Chemin absolu réel du dossier. */
  root: string;
  name: string;
  /** Numéro du volume, à redonner à `folderPresent`. */
  device: number;
  files: ScannedFile[];
  /** Sous-dossiers illisibles (chemins relatifs, vide pour le dossier lui-même) : contenu inconnu, pas supprimé. */
  unreadable: string[];
}

/** missing : dossier ou disque absent ; denied : refusé par macOS ; unreadable : erreur de lecture. */
export type ScanProblem = 'missing' | 'denied' | 'notFolder' | 'unreadable';

/** Pourquoi `scanFolder` a échoué. */
export function scanProblemOf(error: unknown): ScanProblem {
  const kind = (error as { kind?: unknown } | null)?.kind;
  return kind === 'missing' || kind === 'denied' || kind === 'notFolder' ? kind : 'unreadable';
}

export interface WrittenFile {
  path: string;
  size: number;
  modified: number;
}

/** Fichier du disque, lu à la demande (rien n'est chargé en mémoire tant qu'on ne le lit pas). */
export function nativeFile(path: string, size: number, modified: number): MediaFile {
  const name = basename(path);
  const type = mimeTypeOf(name);
  const url = convertFileSrc(path);
  return {
    name,
    size,
    lastModified: modified,
    type,
    path,
    browserFile: null,
    directUrl: url,
    exifInput: url,
    read: async (start, end) => new Uint8Array(await invoke<ArrayBuffer>('read_file_range', { path, start, end })),
    blob: async () => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Lecture impossible (${response.status}) : ${path}`);
      const blob = await response.blob();
      return blob.type || !type ? blob : new Blob([blob], { type });
    },
  };
}

export async function pickFolders(): Promise<string[]> {
  const result = await open({ directory: true, multiple: true, title: 'Ajouter des dossiers à MetaMap' });
  if (!result) return [];
  return Array.isArray(result) ? result : [result];
}

export function scanFolder(path: string): Promise<ScanResult> {
  return invoke<ScanResult>('scan_folder', { path, extensions: MEDIA_EXTENSIONS });
}

/** Le dossier est-il toujours là, sur le même volume (`device` donné par `scanFolder`) ? */
export function folderPresent(path: string, device: number): Promise<boolean> {
  return invoke<boolean>('folder_present', { path, device });
}

/**
 * Lire `root` lit-il aussi le dossier `path` ? Non s'il est dans une partie que MetaMap saute, comme
 * le dossier « Bibliothèque » de macOS, où se trouvent iCloud Drive et Google Drive.
 */
export function folderCovers(root: string, path: string): Promise<boolean> {
  return invoke<boolean>('folder_covers', { root, path });
}

/** missing : fichier ou disque absent ; changed : ce n'est plus le fichier lu ; refused : refusé par macOS. */
export type TrashProblem = 'missing' | 'changed' | 'refused';

export interface TrashOutcome {
  path: string;
  problem: TrashProblem | null;
  message: string | null;
}

/**
 * Met les fichiers dans la Corbeille du Mac. Chacun n'y va que s'il est toujours celui que MetaMap a
 * lu (même taille, même date) ; sinon il reste en place et `problem` dit pourquoi.
 */
export function moveToMacTrash(files: Array<{ path: string; size: number; modified: number }>): Promise<TrashOutcome[]> {
  return invoke('move_to_trash', { files });
}

/** Enregistre une copie dans le dossier du fichier d'origine, sans jamais écraser un fichier. */
export async function saveNextTo(originalPath: string, name: string, blob: Blob): Promise<WrittenFile> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return invoke<WrittenFile>('save_next_to', bytes, {
    headers: { 'x-original': encodeURIComponent(originalPath), 'x-name': encodeURIComponent(name) },
  });
}

/** Demande où copier des fichiers ; null si l'utilisateur annule. */
export async function pickDestination(): Promise<string | null> {
  const destination = await open({ directory: true, multiple: false, title: 'Copier dans le dossier…' });
  return typeof destination === 'string' ? destination : null;
}

/** Noms des fichiers de ces dossiers, sans leurs sous-dossiers ; liste vide pour un dossier illisible. */
export function folderNames(paths: string[]): Promise<string[][]> {
  return invoke<string[][]>('folder_names', { paths });
}

/**
 * missing : original absent ou illisible ; changed : modifié pendant la copie ; different : la copie
 * relue n'était pas identique ; tooLarge : trop gros pour ce format de disque ; refused : refusé.
 */
export type CopyProblem = 'missing' | 'changed' | 'different' | 'tooLarge' | 'refused';

export interface CopyReport {
  /** Chemins des originaux copiés, et de ceux dont une copie identique était déjà là. */
  copied: string[];
  already: string[];
  /** Parmi eux, ceux dont la copie déjà là porte d'autres dates : elle n'est pas modifiée. */
  otherDates: string[];
  /** Copiés, mais le disque d'arrivée n'a pas gardé toutes les dates ou étiquettes du Finder. */
  incomplete: string[];
  problems: Array<{ path: string; problem: CopyProblem; message: string }>;
  stopped: 'cancelled' | 'full' | 'missing' | null;
  /** Place nécessaire et place libre, quand elle manque avant de commencer. */
  needed: number;
  available: number;
}

/**
 * Copie des groupes de fichiers (une photo, puis ses fichiers liés, qui gardent le même nom). Chaque
 * copie est relue et comparée à l'original ; ses dates et étiquettes sont reprises ; rien n'est écrasé.
 */
export function copyFiles(groups: string[][], destination: string): Promise<CopyReport> {
  return invoke<CopyReport>('copy_files', { groups, destination });
}

export function cancelCopy(): Promise<void> {
  return invoke('cancel_copy');
}

export interface CopyProgress {
  files: number;
  totalFiles: number;
  bytes: number;
  totalBytes: number;
}

export function onCopyProgress(handler: (progress: CopyProgress) => void): () => void {
  let unlisten: (() => void) | null = null;
  let stopped = false;
  void listen<CopyProgress>('copy-progress', (event) => handler(event.payload)).then((stop) => {
    if (stopped) stop();
    else unlisten = stop;
  });
  return () => {
    stopped = true;
    unlisten?.();
  };
}

export function revealInFinder(path: string): Promise<void> {
  return revealItemInDir(path);
}

/** Ouvre une adresse web dans le navigateur par défaut du Mac (adresses permises : capabilities/default.json). */
export function openInBrowser(url: string): Promise<void> {
  return openUrl(url);
}

/** Adresse de la vignette fabriquée par macOS ; la date de modification évite de resservir une ancienne vignette. */
export function nativeThumbnailUrl(path: string, size: number, version: number): string {
  return `${convertFileSrc(path, 'thumb')}?size=${Math.round(size)}&v=${Math.round(version)}`;
}

/** Préparation des vignettes à l'avance : où elle en est, et pourquoi elle attend. */
export interface PreparationStatus {
  done: number;
  total: number;
  /** « batterie », « économie d'énergie » ou « cache plein » ; null quand elle avance. */
  paused: string | null;
  analysis: AnalysisStatus;
}

/** Analyse des photos, faite en même temps que les vignettes (analysis.rs). */
export interface AnalysisStatus {
  done: number;
  total: number;
  /** « arrêtée », « batterie », « économie d'énergie », « enregistrement impossible » ou « indisponible ». */
  paused: string | null;
  /** Il reste des photos à voir ; faux une fois la liste finie, même si certaines étaient inaccessibles. */
  running: boolean;
  /** Fichiers écartés par les Réglages : vidéos, dossiers à ne pas analyser. */
  skipped: number;
  /** Nom du dernier fichier commencé. */
  current: string | null;
  /** Fichiers traités en même temps, et fichiers des disques lents déjà lus d'avance. */
  workers: number;
  ahead: number;
}

/** Fichier à préparer : chemin, taille de vignette, poids et date de modification déjà connus, et s'il est à analyser. */
export type PreparationItem = [path: string, size: number, bytes: number, modified: number, analyse: boolean];

export interface PreparationOptions {
  /** Analyser les photos, et pas seulement préparer leurs vignettes. */
  enabled: boolean;
  text: boolean;
  onBattery: boolean;
  pace: AnalysisPace;
}

/** Remplace la liste des fichiers à préparer, dans l'ordre voulu. */
export function prepareThumbnails(items: PreparationItem[], options: PreparationOptions): Promise<PreparationStatus> {
  return invoke<PreparationStatus>('prepare_thumbnails', { items, options });
}

/** Fichier vu par l'analyse, et son état à ce moment-là. */
export interface SortedFile {
  path: string;
  size: number;
  modified: number;
  /** Plus c'est bas, plus la photo est floue. */
  sharpness: number;
}

export interface FilesToSort {
  /** Peut-être floues, de la plus floue à la moins floue. */
  blurry: SortedFile[];
  unreadable: SortedFile[];
  /** Tickets, notes, écrans : images « utilitaires » selon macOS. */
  documents: SortedFile[];
}

/** Fichiers à trier dans l'onglet Ménage, d'après l'analyse. */
export function filesToSort(): Promise<FilesToSort> {
  return invoke<FilesToSort>('files_to_sort');
}

/** Redonne leur chance aux fichiers que macOS n'a pas su ouvrir ; ils seront revus avec la prochaine liste. */
export function retryUnreadable(): Promise<number> {
  return invoke<number>('retry_unreadable');
}

/** Efface les résultats de l'analyse pour ces dossiers du disque. */
export function forgetAnalysed(folders: string[]): Promise<number> {
  return invoke<number>('forget_analysed', { folders });
}

/** Analyse sans attendre que le Mac soit branché, jusqu'à la fin de la bibliothèque. */
export function analyseNow(): Promise<void> {
  return invoke('analyse_now');
}

/** Arrête l'analyse tout de suite ; elle reprend avec la prochaine liste envoyée avec `analyse`. */
export function pauseAnalysis(): Promise<void> {
  return invoke('pause_analysis');
}

export interface AnalysisInfo {
  /** Fichiers analysés, y compris ceux des disques débranchés. */
  count: number;
  unreadable: number;
  bytes: number;
}

export function analysisInfo(): Promise<AnalysisInfo> {
  return invoke<AnalysisInfo>('analysis_info');
}

/** Efface tous les résultats et arrête l'analyse. */
export function clearAnalysis(): Promise<void> {
  return invoke('clear_analysis');
}

/** Recherche dans les résultats de l'analyse ; une photo répond si l'un des critères est vrai. */
export interface AnalysisQuery {
  /** Mots d'Apple, en anglais ; `sure` : seulement les plus sûrs. */
  labels?: string[];
  sure?: boolean;
  /** Texte lu dans la photo ; `whole` : le mot entier, pas seulement son début. */
  text?: string;
  whole?: boolean;
  codes?: boolean;
  /** Nombre de visages, et place minimale du plus grand (part de la photo). */
  faces?: { min: number; max: number; area: number };
}

/** Pour chaque recherche, les chemins des photos qui répondent, de la plus belle à la moins belle. */
export function searchAnalysis(queries: AnalysisQuery[]): Promise<string[][]> {
  return invoke<string[][]>('search_analysis', { queries });
}

export interface PhotoAnalysis {
  /** Mots d'Apple, en anglais, du plus sûr au moins sûr. */
  labels: string[];
  text: string;
  codes: string[];
}

/** Ce que l'analyse sait d'une photo ; null si elle n'est pas encore analysée. */
export function photoAnalysis(path: string): Promise<PhotoAnalysis | null> {
  return invoke<PhotoAnalysis | null>('photo_analysis', { path });
}

export function onThumbnailPreparation(handler: (status: PreparationStatus) => void): () => void {
  let unlisten: (() => void) | null = null;
  let stopped = false;
  void listen<PreparationStatus>('thumbnails-preparation', (event) => handler(event.payload)).then((stop) => {
    if (stopped) stop();
    else unlisten = stop;
  });
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/** Parcours de mesure (scripts/bench) : fichier du journal, ou null en usage normal. */
export function benchOutput(): Promise<string | null> {
  return invoke<string | null>('bench_output');
}

export function benchWrite(lines: string[]): Promise<void> {
  return invoke('bench_write', { lines });
}

export function launchPaths(): Promise<string[]> {
  return invoke<string[]>('launch_paths');
}

export function thumbnailCacheSize(): Promise<number> {
  return invoke<number>('thumbnail_cache_size');
}

export function clearThumbnailCache(): Promise<void> {
  return invoke('clear_thumbnail_cache');
}

/** Fichier de la bibliothèque (favoris, albums, corbeille, dossiers, réglages), géré par `library.rs`. */
export const libraryBackend: FileBackend = {
  load: () => invoke('library_load'),
  set: (key, json) => invoke('library_set', { key, json }),
  setMany: (values) => invoke('library_set_many', { values }),
  onError: (handler) => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void listen<string>('library-error', (event) => handler(event.payload)).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },
};

export interface LibraryBackup {
  name: string;
  /** Date de l'état sauvegardé, en millisecondes. */
  modified: number;
  size: number;
  kind: 'daily' | 'before-restore' | 'before-import';
}

export interface LibraryInfo {
  path: string;
  exists: boolean;
  backups: LibraryBackup[];
  lastError: string | null;
}

export function libraryInfo(): Promise<LibraryInfo> {
  return invoke<LibraryInfo>('library_info');
}

/** Remplace les données par une sauvegarde, après avoir copié l'état actuel. */
export function restoreLibraryBackup(name: string): Promise<void> {
  return invoke('library_restore', { name });
}

/** Demande où enregistrer, puis exporte. Renvoie le chemin, ou null si l'on annule. */
export function exportLibrary(): Promise<string | null> {
  return invoke<string | null>('library_export');
}

/** Demande un fichier de sauvegarde, puis remplace les données. Renvoie son nom, ou null si l'on annule. */
export function importLibrary(): Promise<string | null> {
  return invoke<string | null>('library_import');
}

export type DropEvent = { type: 'enter' } | { type: 'leave' } | { type: 'drop'; paths: string[] };

/** Glisser-déposer depuis le Finder : l'application reçoit les chemins complets. */
export function onFileDrop(handler: (event: DropEvent) => void): () => void {
  let unlisten: (() => void) | null = null;
  let disposed = false;
  void getCurrentWebview()
    .onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter') handler({ type: 'enter' });
      else if (payload.type === 'leave') handler({ type: 'leave' });
      else if (payload.type === 'drop') handler({ type: 'drop', paths: payload.paths });
    })
    .then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/** Suit en direct les dossiers donnés (remplace la liste précédente ; vide : arrête le suivi). */
export function watchFolders(paths: string[]): Promise<void> {
  return invoke('watch_folders', { paths, extensions: MEDIA_EXTENSIONS });
}

/** Dossiers suivis où des fichiers ont été ajoutés, modifiés, renommés ou supprimés (chemins réels). */
export function onFoldersChanged(handler: (paths: string[]) => void): () => void {
  let unlisten: (() => void) | null = null;
  let stopped = false;
  void listen<string[]>('folders-changed', (event) => handler(event.payload)).then((stop) => {
    if (stopped) stop();
    else unlisten = stop;
  });
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/**
 * Empreintes rapides, pour reconnaître un fichier déplacé ou un doublon (voir lib/fileIdentity.ts) ; null : illisible.
 * `stoppable` : `stopDuplicates` l'interrompt entre deux fichiers, et la promesse est alors refusée.
 */
export function identifyFiles(paths: string[], stoppable = false): Promise<Array<string | null>> {
  return invoke<Array<string | null>>('identify_files', { paths, stoppable });
}

/** Arrête tout de suite la recherche ou la réunion des doublons ; un groupe déjà vérifié est terminé. */
export function stopDuplicates(): Promise<void> {
  return invoke('stop_duplicates');
}

/** Dates, étiquettes et commentaires du Finder ; null pour un fichier illisible. */
export function describeCopies(paths: string[]): Promise<Array<CopyDetails | null>> {
  return invoke<Array<CopyDetails | null>>('describe_copies', { paths });
}

export interface KnownFile {
  path: string;
  size: number;
  modified: number;
}

export interface UniteRequest {
  keep: KnownFile;
  /** Copies comparées une dernière fois ; elles ne sont pas modifiées. */
  others: KnownFile[];
  created: FileDate | null;
  modified: FileDate | null;
  marks: Array<{ from: string; name: string }>;
  /** Étiquettes à retirer (annulation). */
  unmark?: string[];
}

/** stopped : pas commencé, à la demande de l'utilisateur. */
export type UniteProblem = 'missing' | 'changed' | 'different' | 'refused' | 'stopped';

export interface UniteOutcome {
  problem: UniteProblem | null;
  message: string | null;
  /** Date de modification du fichier gardé, en millisecondes. */
  modified: number;
}

/** Vérifie que les copies de chaque groupe sont identiques, puis reporte dates et étiquettes sur celle qu'on garde. */
export function uniteCopies(groups: UniteRequest[]): Promise<UniteOutcome[]> {
  return invoke<UniteOutcome[]>('unite_copies', { groups });
}

/** Dossier déplacé, renommé ou supprimé, alors que son disque est bien branché ? */
export function folderGone(path: string): Promise<boolean> {
  return invoke<boolean>('folder_gone', { path });
}

/** Informations lues par l'application (ImageIO pour les photos, structure MP4 / QuickTime pour les vidéos). */
export interface NativeMediaInfo {
  /** Dimensions affichées (orientation appliquée). */
  width: number;
  height: number;
  /** Photo : « 2024:07:14 10:00:00 » (heure locale) ; vidéo : « 2024-07-14T10:00:00+0200 » ou « … UTC ». */
  date?: string;
  make?: string;
  model?: string;
  lens?: string;
  description?: string;
  lat?: number;
  lon?: number;
  fNumber?: number;
  exposureTime?: number;
  focalLength?: number;
  iso?: number;
  duration?: number;
  fps?: number;
  codec?: string;
  metadataCount: number;
}

/** Plusieurs fichiers à la fois, dans l'ordre des chemins ; null : format à lire dans la page. */
export function readMediaInfo(paths: string[]): Promise<Array<NativeMediaInfo | null>> {
  return invoke<Array<NativeMediaInfo | null>>('read_media_info', { paths });
}

/** Tous les noms d'un dossier ouvert et de ses sous-dossiers, pour savoir s'il est réservé aux photos. */
export function listFolderNames(root: string): Promise<FolderListing> {
  return invoke<FolderListing>('list_folder_names', { root });
}

/** missing : absent ; changed : modifié depuis sa lecture ; exists : nom déjà pris ; refused : refusé par macOS. */
export type MoveProblem = 'missing' | 'changed' | 'exists' | 'refused';

export interface OrganizeOutcome {
  /** Rangement enregistré, à donner à `undoOrganize` et à `settleOrganize` ; null s'il n'y en a pas. */
  id: string | null;
  /** Chemins relatifs au dossier rangé ; `to` est le nom réel sur le disque. */
  moved: Array<{ from: string; to: string }>;
  problems: Array<{ path: string; problem: MoveProblem; message: string }>;
  /** cancelled : arrêté à la demande ; missing : disque débranché. */
  stopped: 'cancelled' | 'missing' | null;
}

/**
 * Déplace des fichiers dans un dossier ouvert (`root`), groupe par groupe : tous les fichiers d'un
 * groupe, ou aucun. Aucun fichier n'est remplacé, copié ni supprimé.
 */
export function organizeFiles(root: string, label: string, groups: PlannedFile[][]): Promise<OrganizeOutcome> {
  return invoke<OrganizeOutcome>('organize_files', { root, label, groups });
}

/** Remet en place les fichiers d'un rangement, même après un redémarrage. */
export function undoOrganize(id: string): Promise<OrganizeOutcome> {
  return invoke<OrganizeOutcome>('undo_organize', { id });
}

export function cancelOrganize(): Promise<void> {
  return invoke('cancel_organize');
}

export interface OrganizeEntry {
  id: string;
  date: number;
  /** Dossier rangé (chemin réel), et son nom dans la bibliothèque à ce moment-là. */
  root: string;
  label: string;
  files: number;
  /** Faux si l'application ou le disque s'est arrêté en route. */
  finished: boolean;
}

/** Rangements qui peuvent être annulés, du plus récent au plus ancien. */
export function organizeHistory(): Promise<OrganizeEntry[]> {
  return invoke<OrganizeEntry[]>('organize_history');
}

export interface PendingMoves {
  /** Déplacements dont la bibliothèque n'a pas été prévenue : l'application s'est arrêtée juste avant. */
  ready: Array<{ id: string; root: string; label: string; moved: OrganizeOutcome['moved'] }>;
  /** Rangements dont le disque n'est pas branché. */
  waiting: number;
}

export function pendingMoves(): Promise<PendingMoves> {
  return invoke<PendingMoves>('pending_moves');
}

/** La bibliothèque est enregistrée avec les nouveaux chemins de ce rangement (ou de son retour). */
export function settleOrganize(id: string): Promise<void> {
  return invoke('settle_organize', { id });
}

export function onOrganizeProgress(handler: (progress: { done: number; total: number }) => void): () => void {
  let unlisten: (() => void) | null = null;
  let stopped = false;
  void listen<{ done: number; total: number }>('organize-progress', (event) => handler(event.payload)).then((stop) => {
    if (stopped) stop();
    else unlisten = stop;
  });
  return () => {
    stopped = true;
    unlisten?.();
  };
}

export type MenuCommand = 'add-folder' | 'refresh-folders' | 'tiles-larger' | 'tiles-smaller' | 'undo' | 'show-palette' | 'show-shortcuts';

/** Commandes de la barre de menus propres à MetaMap (Fichier > Ajouter un dossier…). */
export function onMenuCommand(handler: (command: MenuCommand) => void): () => void {
  let unlisten: (() => void) | null = null;
  let disposed = false;
  void listen<MenuCommand>('menu', (event) => handler(event.payload)).then((stop) => {
    if (disposed) stop();
    else unlisten = stop;
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/** Plein écran de la fenêtre de l'application (visionneuse, diaporama). */
export function setWindowFullscreen(on: boolean): Promise<void> {
  return getCurrentWindow().setFullscreen(on);
}

export function isWindowFullscreen(): Promise<boolean> {
  return getCurrentWindow().isFullscreen();
}

/** Prévient à chaque redimensionnement de la fenêtre (entrée ou sortie du plein écran comprises). */
export function onWindowResized(handler: () => void): () => void {
  let unlisten: (() => void) | null = null;
  let disposed = false;
  void getCurrentWindow()
    .onResized(() => handler())
    .then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/** Enregistre un texte (export CSV…) là où l'utilisateur le choisit ; renvoie le chemin, ou null si l'on annule. */
export function saveTextFile(options: { title: string; fileName: string; filterName: string; extension: string; contents: string }): Promise<string | null> {
  return invoke<string | null>('save_text_file', options);
}
