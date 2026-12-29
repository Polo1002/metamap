import { detectKind } from '../files';

/**
 * Ce que disent les noms de fichiers : lesquels vont ensemble (photo, réglages de retouche, vidéo
 * d'une Live Photo…), lesquels ne sont que des informations sur une photo, et quelle date ils portent.
 */

/** Anciennes vidéos et photos en relief : MetaMap ne les affiche pas, mais ce sont bien des souvenirs. */
const OLD_EXTENSIONS = new Set(['mpg', 'mpeg', 'mpe', 'wmv', '3g2', 'mpo']);
/** Photos brutes des appareils : MetaMap ne les affiche pas, mais elles accompagnent leur JPEG. */
const RAW_EXTENSIONS = new Set(['dng', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raf', 'rw2', 'orf', 'pef', 'srw', 'x3f', '3fr', 'iiq', 'gpr', 'insp', 'insv']);

/** Fichiers qui n'existent que pour accompagner une photo ou une vidéo du même nom. */
const COMPANION_EXTENSIONS = new Set(['xmp', 'aae', 'thm', 'lrv', 'lrf', 'mp']);
/** Mêmes fichiers, mais dont l'extension sert aussi à autre chose : il faut la photo ou la vidéo à côté. */
const SHARED_EXTENSIONS = new Set(['srt', 'wav', 'json', 'gpx', 'xml']);

/** Fichiers que les systèmes et Google Photos déposent d'eux-mêmes dans un dossier de photos. */
const FOLDER_FILES = new Set(['thumbs.db', 'ehthumbs.db', 'desktop.ini', 'icon\r', 'picasa.ini', 'métadonnées.json', 'metadata.json']);

/** Écriture unique d'un nom, sans distinction de casse ni de forme d'accent, pour comparer. */
export const fold = (name: string) => name.normalize('NFC').toLowerCase();

function splitExtension(name: string): [stem: string, ext: string] {
  const index = name.lastIndexOf('.');
  return index <= 0 ? [name, ''] : [name.slice(0, index), name.slice(index + 1).toLowerCase()];
}

/** Photo ou vidéo que MetaMap ne sait pas lire. */
const isUnreadable = (name: string) => RAW_EXTENSIONS.has(splitExtension(name)[1]) || OLD_EXTENSIONS.has(splitExtension(name)[1]);
export const isPhotoOrVideo = (name: string) => detectKind(name) !== null || isUnreadable(name);
export const isFolderFile = (name: string) => FOLDER_FILES.has(fold(name));

const GOOGLE_SUFFIX = 'supplemental-metadata';

/**
 * Nom de la photo décrite par un fichier d'informations qui porte son nom entier :
 * « IMG_1.JPG.xmp », « IMG_1.JPG.json », « IMG_1.JPG.supplemental-metadata.json » (Google Photos, qui
 * raccourcit souvent la fin, et écrit « IMG_1.JPG.supplemental-metadata(1).json » pour « IMG_1(1).JPG »).
 */
export function describedPhoto(name: string): string | null {
  const [stem, ext] = splitExtension(name);
  if (ext !== 'json' && ext !== 'xmp') return null;
  if (isPhotoOrVideo(stem)) return stem;
  if (ext !== 'json') return null;
  const google = /^(.+)\.([a-z-]+)(\(\d+\))?$/i.exec(stem);
  if (!google || !GOOGLE_SUFFIX.startsWith(google[2].toLowerCase()) || !isPhotoOrVideo(google[1])) return null;
  if (!google[3]) return google[1];
  const [photo, photoExt] = splitExtension(google[1]);
  return `${photo}${google[3]}.${google[1].slice(-photoExt.length)}`;
}

/**
 * Nom commun aux fichiers d'une même prise : « IMG_0001.HEIC », « IMG_0001.MOV », « IMG_0001.AAE » et
 * « IMG_E0001.JPG » vont ensemble. Deux fichiers ne sont liés que dans le même dossier.
 */
export function familyOf(name: string): string {
  const [base, ext] = splitExtension(describedPhoto(name) ?? name);
  let stem = base;
  // Pixel : « PXL_20240714_101500123.MP~2.jpg », et la partie filmée « PXL_20240714_101500123.MP ».
  const pixel = /^PXL_\d{8}_\d{9}/i.exec(stem);
  if (pixel) return fold(pixel[0]);
  // « IMG_1.JPG.aae » : le nom entier de la photo, puis l'extension du fichier d'informations.
  if (COMPANION_EXTENSIONS.has(ext) && isPhotoOrVideo(stem)) stem = splitExtension(stem)[0];
  stem = stem.replace(/(?:[-_](?:modifié|modifie|edited)|~\d+)$/iu, '');
  // iPhone : photo retouchée (E) et réglages d'origine (O). GoPro : vidéo légère (GL) de GH ou GX.
  stem = stem.replace(/^IMG_[EO](\d{4,})$/i, 'IMG_$1').replace(/^G[LHX](\d{6})$/i, 'G$1');
  return fold(stem.normalize('NFC'));
}

/** Fichier d'informations sur une photo ? `families` : prises des photos et vidéos du même dossier. */
export function isCompanion(name: string, families: ReadonlySet<string>): boolean {
  const [, ext] = splitExtension(name);
  // Pixel : « PXL_20240714_101500123.MP~2 », partie filmée d'une photo retouchée.
  if (COMPANION_EXTENSIONS.has(ext) || /^mp~\d+$/.test(ext) || describedPhoto(name) !== null) return true;
  return SHARED_EXTENSIONS.has(ext) && families.has(familyOf(name));
}

/**
 * Prise à laquelle se rattache un fichier d'informations ; null si aucune photo du dossier ne lui
 * correspond. darktable numérote les retouches d'une même photo : « IMG_1_01.CR2.xmp » pour « IMG_1.CR2 ».
 */
export function companionFamily(name: string, families: ReadonlySet<string>): string | null {
  const own = familyOf(name);
  if (families.has(own)) return own;
  const version = /^(.+)_\d{2}(\.[^.]+)\.xmp$/i.exec(name);
  const original = version && familyOf(version[1] + version[2]);
  return original && families.has(original) ? original : null;
}

/** Première année où une date de fichier est plausible : avant, c'est un numéro. */
const FIRST_YEAR = 1990;

/**
 * Date écrite dans un nom de fichier par un téléphone ou une application : « IMG_20240714_101500 »,
 * « IMG-20240714-WA0001 », « Screenshot_20240714-101500 », « Capture d’écran 2024-07-14 à 10.15.00 ».
 * L'heure vaut midi quand le nom ne la donne pas. Null si aucun nombre n'est une vraie date.
 */
export function dateFromName(name: string, now = new Date()): Date | null {
  return readDate(name, now)?.date ?? null;
}

/**
 * Heure locale écrite dans le nom par le téléphone ; null si le nom ne donne que le jour, ou une heure
 * universelle comme le font les Pixel (« PXL_20240714_101500123 »).
 */
export function clockFromName(name: string, now = new Date()): Date | null {
  const found = /^PXL_/i.test(name) ? null : readDate(name, now);
  return found?.timed ? found.date : null;
}

function readDate(name: string, now: Date): { date: Date; timed: boolean } | null {
  const [stem] = splitExtension(name.normalize('NFC'));
  const pattern = /(?<!\d)(\d{4})([-_.]?)(\d{2})\2(\d{2})(?:(?:[-_ T.]|\s(?:à|at)\s)?(\d{2})[-_.:h]?(\d{2})[-_.:m]?(\d{2}))?(?!\d{4})/gu;
  for (const match of stem.matchAll(pattern)) {
    const [, year, , month, day, hour, minute, second] = match;
    const values = [Number(year), Number(month), Number(day)] as const;
    const timed = hour !== undefined && Number(hour) < 24 && Number(minute) < 60 && Number(second) < 60;
    const time = timed ? ([Number(hour), Number(minute), Number(second)] as const) : ([12, 0, 0] as const);
    const date = new Date(values[0], values[1] - 1, values[2], ...time);
    const real = date.getMonth() === values[1] - 1 && date.getDate() === values[2];
    if (real && values[0] >= FIRST_YEAR && date.getTime() <= now.getTime() + 86_400_000) return { date, timed };
  }
  return null;
}

/** Longueur gardée pour un nom de dossier : Windows limite le chemin entier à 260 caractères. */
const MAX_FOLDER_NAME = 80;

/** Texte utilisable dans un nom de dossier sur Mac, Windows et NAS. */
export function safeFolderText(text: string): string {
  return Array.from(
    text
      .normalize('NFC')
      // eslint-disable-next-line no-control-regex
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, MAX_FOLDER_NAME)
    .join('')
    .replace(/^[. ]+|[. ]+$/g, '');
}
