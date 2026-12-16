/**
 * Accès au contenu d'un fichier, qu'il vienne du navigateur (objet File choisi ou déposé) ou du
 * disque du Mac (application). Le reste du code ne dépend que de cette interface.
 */
export interface MediaFile {
  readonly name: string;
  readonly size: number;
  readonly lastModified: number;
  /** Type MIME s'il est connu, sinon chaîne vide. */
  readonly type: string;
  /** Chemin absolu sur le disque : application Mac seulement. */
  readonly path: string | null;
  /** Fichier du navigateur : version web seulement (partage, téléchargement). */
  readonly browserFile: File | null;
  /** Adresse lisible directement par <img> et <video>, sans copie en mémoire : application Mac seulement. */
  readonly directUrl: string | null;
  /** Source à donner à exifr : le fichier lui-même, ou une adresse lue par morceaux. */
  readonly exifInput: Blob | string;
  /** Octets de start (inclus) à end (exclu). */
  read(start: number, end: number): Promise<Uint8Array>;
  /** Contenu complet. */
  blob(): Promise<Blob>;
}

export function fromBrowserFile(file: File): MediaFile {
  return {
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
    type: file.type,
    path: null,
    browserFile: file,
    directUrl: null,
    exifInput: file,
    read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
    blob: async () => file,
  };
}

const MIME_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  '3gp': 'video/3gpp',
  mts: 'video/mp2t',
  m2ts: 'video/mp2t',
};

export function mimeTypeOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index > 0 ? (MIME_TYPES[name.slice(index + 1).toLowerCase()] ?? '') : '';
}
