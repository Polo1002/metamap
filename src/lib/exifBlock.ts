import type { MediaItem } from '../types';

/**
 * Métadonnées d'une photo recopiées dans sa copie retouchée (toujours un JPEG). Le bloc EXIF d'origine
 * est repris tel quel, octet pour octet : date et fuseau, appareil, réglages, position, notes du
 * fabricant. Seuls changent les dimensions, l'orientation (l'image est déjà tournée) et la miniature
 * intégrée, qui montrerait encore l'ancienne image.
 */

const ascii = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const EXIF_HEADER = 'Exif\0\0';
const XMP_HEADER = 'http://ns.adobe.com/xap/1.0/\0';
const IPTC_HEADER = 'Photoshop 3.0\0';
/** Un segment JPEG contient au plus 65 533 octets. */
const MAX_SEGMENT = 65_533;

/** Segments d'un JPEG, avant l'image : [marqueur, début des données, fin]. */
function* jpegSegments(bytes: Uint8Array): Generator<[marker: number, start: number, end: number]> {
  const view = viewOf(bytes);
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return;
    const end = offset + 2 + view.getUint16(offset + 2);
    if (end > bytes.length || end < offset + 4) return;
    yield [marker, offset + 4, end];
    offset = end;
  }
}

const isJpeg = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8;

function fromJpeg(bytes: Uint8Array, header: string): Uint8Array | null {
  for (const [marker, start, end] of jpegSegments(bytes)) {
    if (marker === 0xe1 && end - start > header.length && ascii(bytes, start, header.length) === header) return bytes.slice(start + header.length, end);
  }
  return null;
}

/** Morceau d'un PNG ; `header` : début attendu de son contenu, laissé de côté. */
function fromPng(bytes: Uint8Array, type: string, header = ''): Uint8Array | null {
  const view = viewOf(bytes);
  for (let offset = 8; offset + 12 <= bytes.length; ) {
    const length = view.getUint32(offset);
    const start = offset + 8;
    if (ascii(bytes, offset + 4, 4) === type && ascii(bytes, start, header.length) === header) return bytes.slice(start + header.length, start + length);
    offset += 12 + length;
  }
  return null;
}

function fromWebp(bytes: Uint8Array, type: string): Uint8Array | null {
  const view = viewOf(bytes);
  for (let offset = 12; offset + 8 <= bytes.length; ) {
    const length = view.getUint32(offset + 4, true);
    if (ascii(bytes, offset, 4) === type) return bytes.slice(offset + 8, offset + 8 + length);
    offset += 8 + length + (length % 2);
  }
  return null;
}

/** Boîtes d'un fichier HEIC ou AVIF entre deux positions : [type, début du contenu, fin]. */
function* boxes(bytes: Uint8Array, from: number, to: number): Generator<[type: string, start: number, end: number]> {
  const view = viewOf(bytes);
  for (let offset = from; offset + 8 <= to; ) {
    const short = view.getUint32(offset);
    const long = short === 1 && offset + 16 <= to;
    const size = long ? Number(view.getBigUint64(offset + 8)) : short === 0 ? to - offset : short;
    const start = offset + (long ? 16 : 8);
    if (size < start - offset || offset + size > to) return;
    yield [ascii(bytes, offset + 4, 4), start, offset + size];
    offset += size;
  }
}

function findBox(bytes: Uint8Array, type: string, from: number, to: number): [start: number, end: number] | null {
  for (const [found, start, end] of boxes(bytes, from, to)) if (found === type) return [start, end];
  return null;
}

/**
 * Élément d'un HEIC ou d'un AVIF : « iinf » donne son numéro, « iloc » dit où il se trouve.
 * `isWanted` reçoit son type, puis la fin de sa description (nom, format).
 */
function fromHeif(bytes: Uint8Array, isWanted: (type: string, details: string) => boolean): Uint8Array | null {
  const view = viewOf(bytes);
  const meta = findBox(bytes, 'meta', 0, bytes.length);
  if (!meta) return null;
  const [from, to] = [meta[0] + 4, meta[1]];
  const infos = findBox(bytes, 'iinf', from, to);
  const places = findBox(bytes, 'iloc', from, to);
  if (!infos || !places) return null;

  let wanted: number | null = null;
  for (const [type, start, end] of boxes(bytes, infos[0] + (bytes[infos[0]] === 0 ? 6 : 8), infos[1])) {
    if (type !== 'infe' || bytes[start] < 2) continue;
    const wide = bytes[start] >= 3;
    const typeAt = start + (wide ? 10 : 8);
    if (isWanted(ascii(bytes, typeAt, 4), ascii(bytes, typeAt + 4, Math.min(end - typeAt - 4, 200)))) wanted = wide ? view.getUint32(start + 4) : view.getUint16(start + 4);
  }
  if (wanted === null) return null;

  let offset = places[0];
  const version = bytes[offset];
  const number = (size: number) => {
    let value = 0;
    for (let index = 0; index < size; index++) value = value * 256 + bytes[offset + index];
    offset += size;
    return value;
  };
  offset += 4;
  const sizes = number(2);
  const [offsetSize, lengthSize, baseSize, indexSize] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15, version > 0 ? sizes & 15 : 0];
  const count = number(version < 2 ? 2 : 4);
  for (let item = 0; item < count && offset < places[1]; item++) {
    const id = number(version < 2 ? 2 : 4);
    const method = version > 0 ? number(2) & 15 : 0;
    number(2);
    const base = number(baseSize);
    const extents = Array.from({ length: number(2) }, () => {
      number(indexSize);
      return [number(offsetSize), number(lengthSize)] as const;
    });
    if (id !== wanted) continue;
    // 0 : position dans le fichier ; 1 : dans la boîte « idat ».
    const origin = method === 0 ? 0 : method === 1 ? findBox(bytes, 'idat', from, to)?.[0] : undefined;
    if (origin === undefined) return null;
    const parts = extents.map(([start, length]) => bytes.subarray(origin + base + start, origin + base + start + length));
    const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    parts.reduce((at, part) => (data.set(part, at), at + part.length), 0);
    return data;
  }
  return null;
}

const isPng = (bytes: Uint8Array) => ascii(bytes, 1, 3) === 'PNG';
const isWebp = (bytes: Uint8Array) => ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP';
const isHeif = (bytes: Uint8Array) => ascii(bytes, 4, 4) === 'ftyp';

/** Bloc EXIF (au format TIFF) d'une photo JPEG, HEIC, AVIF, PNG ou WebP ; null s'il n'y en a pas. */
export function readExifBlock(bytes: Uint8Array): Uint8Array | null {
  let block: Uint8Array | null = null;
  if (isJpeg(bytes)) block = fromJpeg(bytes, EXIF_HEADER);
  else if (isPng(bytes)) block = fromPng(bytes, 'eXIf');
  else if (isWebp(bytes)) block = fromWebp(bytes, 'EXIF');
  else if (isHeif(bytes)) {
    // Les quatre premiers octets disent où commence le bloc.
    const data = fromHeif(bytes, (type) => type === 'Exif');
    block = data && data.length > 8 ? data.slice(4 + viewOf(data).getUint32(0)) : null;
  }
  if (block && ascii(block, 0, EXIF_HEADER.length) === EXIF_HEADER) block = block.slice(EXIF_HEADER.length);
  const order = block && ascii(block, 0, 4);
  return order === 'II*\0' || order === 'MM\0*' ? block : null;
}

const TAG = { orientation: 0x0112, exif: 0x8769, width: 0xa002, height: 0xa003, thumbnailStart: 0x0201, thumbnailLength: 0x0202 };

/**
 * Le même bloc, pour l'image retouchée : nouvelles dimensions, orientation normale, plus de miniature.
 * Null si le bloc est abîmé, ou trop grand pour un JPEG.
 */
export function adaptExifBlock(original: Uint8Array, size: { width: number; height: number }): Uint8Array | null {
  let block = original.slice();
  const view = viewOf(block);
  const little = block[0] === 0x49;
  const entriesOf = (start: number) => {
    const count = view.getUint16(start, little);
    if (start + 2 + count * 12 + 4 > block.length) throw new RangeError('bloc EXIF tronqué');
    return { entries: Array.from({ length: count }, (_, index) => start + 2 + index * 12), next: start + 2 + count * 12 };
  };
  const tagAt = (entry: number) => view.getUint16(entry, little);
  const valueAt = (entry: number) => (view.getUint16(entry + 2, little) === 3 ? view.getUint16(entry + 8, little) : view.getUint32(entry + 8, little));
  const setValue = (entry: number, value: number) => {
    if (view.getUint16(entry + 2, little) === 3) view.setUint16(entry + 8, value, little);
    else view.setUint32(entry + 8, value, little);
  };
  try {
    const main = entriesOf(view.getUint32(4, little));
    for (const entry of main.entries) {
      if (tagAt(entry) === TAG.orientation) setValue(entry, 1);
      if (tagAt(entry) !== TAG.exif) continue;
      for (const detail of entriesOf(valueAt(entry)).entries) {
        if (tagAt(detail) === TAG.width) setValue(detail, size.width);
        if (tagAt(detail) === TAG.height) setValue(detail, size.height);
      }
    }
    const second = view.getUint32(main.next, little);
    view.setUint32(main.next, 0, little);
    if (second > 0) {
      const { entries } = entriesOf(second);
      const find = (tag: number) => entries.filter((entry) => tagAt(entry) === tag).map(valueAt)[0];
      const [start, length] = [find(TAG.thumbnailStart), find(TAG.thumbnailLength)];
      if (start !== undefined && length !== undefined && start > 8 && start + length <= block.length) {
        // L'ancienne image ne doit pas rester cachée dans la copie, surtout si on l'a recadrée.
        block.fill(0, start, start + length);
        if (start + length >= block.length - 1) block = block.slice(0, start);
      }
    }
  } catch {
    return null;
  }
  return block.length + EXIF_HEADER.length <= MAX_SEGMENT ? block : null;
}

const pad = (value: number) => String(value).padStart(2, '0');
const exifDate = (date: Date) =>
  `${date.getFullYear()}:${pad(date.getMonth() + 1)}:${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;

type Field = [tag: number, type: 2 | 3 | 4 | 5, value: string | number[]];

/** Bloc EXIF neuf, d'après ce que MetaMap a lu : pour un original dont le bloc ne peut pas être repris. */
export function buildExifBlock(item: Pick<MediaItem, 'date' | 'hasCaptureDate' | 'make' | 'model' | 'lens' | 'lat' | 'lon' | 'manualPlace'>): Uint8Array | null {
  const degrees = (value: number) => {
    const seconds = Math.round(Math.abs(value) * 3600 * 1000);
    return [Math.floor(seconds / 3_600_000), 1, Math.floor((seconds % 3_600_000) / 60_000), 1, seconds % 60_000, 1000];
  };
  const text = (value: string) => value.normalize('NFD').replace(/[^\x20-\x7e]/g, '');
  const date = item.hasCaptureDate ? exifDate(item.date) : null;
  const main: Field[] = [];
  if (item.make) main.push([0x010f, 2, text(item.make)]);
  if (item.model) main.push([0x0110, 2, text(item.model)]);
  main.push([TAG.orientation, 3, [1]]);
  if (date) main.push([0x0132, 2, date]);
  const details: Field[] = date ? [[0x9003, 2, date], [0x9004, 2, date]] : [];
  if (item.lens) details.push([0xa434, 2, text(item.lens)]);
  // Un lieu ajouté à la main reste dans MetaMap : il n'est jamais écrit dans un fichier.
  const gps: Field[] =
    item.lat === undefined || item.lon === undefined || item.manualPlace
      ? []
      : [[1, 2, item.lat < 0 ? 'S' : 'N'], [2, 5, degrees(item.lat)], [3, 2, item.lon < 0 ? 'W' : 'E'], [4, 5, degrees(item.lon)]];
  if (!date && !item.make && !item.model && gps.length === 0) return null;

  const WIDTH = { 2: 1, 3: 2, 4: 4, 5: 4 };
  const countOf = ([, type, value]: Field) => (type === 2 ? value.length + 1 : type === 5 ? value.length / 2 : value.length);
  const bytesOf = (field: Field) => (field[1] === 5 ? 8 : WIDTH[field[1]]) * countOf(field);
  const sizeOf = (fields: Field[]) => 6 + fields.length * 12 + fields.reduce((sum, field) => sum + (bytesOf(field) > 4 ? bytesOf(field) + (bytesOf(field) % 2) : 0), 0);
  const links = (details.length > 0 ? 1 : 0) + (gps.length > 0 ? 1 : 0);
  const detailsAt = 8 + sizeOf(main) + links * 12;
  const gpsAt = detailsAt + (details.length > 0 ? sizeOf(details) : 0);
  if (details.length > 0) main.push([TAG.exif, 4, [detailsAt]]);
  if (gps.length > 0) main.push([0x8825, 4, [gpsAt]]);

  const block = new Uint8Array(gpsAt + (gps.length > 0 ? sizeOf(gps) : 0));
  const view = viewOf(block);
  block.set([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8]);
  const writeFields = (fields: Field[], start: number) => {
    view.setUint16(start, fields.length);
    let extra = start + 6 + fields.length * 12;
    fields.forEach((field, index) => {
      const [tag, type, value] = field;
      const entry = start + 2 + index * 12;
      view.setUint16(entry, tag);
      view.setUint16(entry + 2, type);
      view.setUint32(entry + 4, countOf(field));
      let at = entry + 8;
      if (bytesOf(field) > 4) {
        view.setUint32(entry + 8, extra);
        at = extra;
        extra += bytesOf(field) + (bytesOf(field) % 2);
      }
      if (typeof value === 'string') for (const [position, letter] of [...value].entries()) block[at + position] = letter.charCodeAt(0);
      else value.forEach((entryValue, position) => (type === 3 ? view.setUint16(at + position * 2, entryValue) : view.setUint32(at + position * 4, entryValue)));
    });
  };
  writeFields(main, 8);
  if (details.length > 0) writeFields(details, detailsAt);
  if (gps.length > 0) writeFields(gps, gpsAt);
  return block;
}

/** Légende, mots-clés et notes (Lightroom, digiKam, Aperçu…) au format XMP. */
export function readXmp(bytes: Uint8Array): string | null {
  let xmp: Uint8Array | null = null;
  if (isJpeg(bytes)) xmp = fromJpeg(bytes, XMP_HEADER);
  // Texte non compressé, sans langue : la seule forme que la norme XMP prévoit dans un PNG.
  else if (isPng(bytes)) xmp = fromPng(bytes, 'iTXt', 'XML:com.adobe.xmp\0\0\0\0\0');
  else if (isWebp(bytes)) xmp = fromWebp(bytes, 'XMP ');
  else if (isHeif(bytes)) xmp = fromHeif(bytes, (type, details) => type === 'mime' && details.includes('application/rdf+xml'));
  return xmp && new TextDecoder().decode(xmp);
}

/** Légende et mots-clés d'un JPEG au format IPTC, plus ancien ; sans la miniature rangée à côté. */
export function readIptc(bytes: Uint8Array): Uint8Array | null {
  if (!isJpeg(bytes)) return null;
  const view = viewOf(bytes);
  for (const [marker, start, end] of jpegSegments(bytes)) {
    if (marker !== 0xed || ascii(bytes, start, IPTC_HEADER.length) !== IPTC_HEADER) continue;
    for (let offset = start + IPTC_HEADER.length; offset + 12 <= end && ascii(bytes, offset, 4) === '8BIM'; ) {
      const nameLength = bytes[offset + 6] + 1;
      const sizeAt = offset + 6 + nameLength + (nameLength % 2);
      if (sizeAt + 4 > end) break;
      const next = sizeAt + 4 + view.getUint32(sizeAt);
      if (next > end) break;
      if (view.getUint16(offset + 4) === 0x0404) return bytes.slice(offset, next);
      offset = next + ((next - sizeAt) % 2);
    }
  }
  return null;
}

/**
 * Ce qui reste vrai après une retouche. Le reste décrit l'ancienne image (recadrage, visages, partie
 * filmée, relief) et tromperait les autres applications.
 */
const KEPT_XMP = new Set([
  'http://purl.org/dc/elements/1.1/',
  'http://ns.adobe.com/xap/1.0/',
  'http://ns.adobe.com/xap/1.0/rights/',
  'http://ns.adobe.com/photoshop/1.0/',
  'http://ns.adobe.com/lightroom/1.0/',
  'http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/',
  'http://iptc.org/std/Iptc4xmpExt/2008-02-29/',
  'http://www.digikam.org/ns/1.0/',
]);
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

export function adaptXmp(xmp: string): string | null {
  const document = new DOMParser().parseFromString(xmp.replace(/^\uFEFF/, ''), 'application/xml');
  if (document.querySelector('parsererror')) return null;
  let kept = 0;
  for (const description of Array.from(document.getElementsByTagNameNS(RDF, 'Description'))) {
    // Une description peut en contenir une autre (structure) : son parent est déjà trié.
    if ((description.parentNode as Element | null)?.localName !== 'RDF') continue;
    for (const attribute of Array.from(description.attributes)) {
      if (attribute.namespaceURI === RDF || attribute.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
      if (attribute.namespaceURI && KEPT_XMP.has(attribute.namespaceURI)) kept += 1;
      else description.removeAttributeNode(attribute);
    }
    for (const child of Array.from(description.children)) {
      if (child.namespaceURI && KEPT_XMP.has(child.namespaceURI)) kept += 1;
      else child.remove();
    }
  }
  return kept > 0 ? new XMLSerializer().serializeToString(document) : null;
}

export interface Metadata {
  exif?: Uint8Array | null;
  xmp?: string | null;
  iptc?: Uint8Array | null;
}

/** JPEG avec ces métadonnées, à la place de celles qu'il contenait. */
export function insertMetadata(jpeg: Uint8Array, { exif, xmp, iptc }: Metadata): Uint8Array {
  if (!isJpeg(jpeg)) return jpeg;
  const encoder = new TextEncoder();
  const blocks: Array<[marker: number, header: string, data: Uint8Array | null | undefined]> = [
    [0xe1, EXIF_HEADER, exif],
    [0xe1, XMP_HEADER, xmp ? encoder.encode(xmp) : null],
    [0xed, IPTC_HEADER, iptc],
  ];
  const segments = blocks.flatMap(([marker, header, data]) => {
    if (!data || header.length + data.length > MAX_SEGMENT) return [];
    const length = header.length + data.length;
    const segment = new Uint8Array(4 + length);
    segment.set([0xff, marker, (length + 2) >> 8, (length + 2) & 0xff]);
    segment.set(encoder.encode(header), 4);
    segment.set(data, 4 + header.length);
    return [segment];
  });
  const old = [...jpegSegments(jpeg)].filter(([marker]) => marker === 0xe1 || marker === 0xed);
  const kept: Uint8Array[] = [];
  let from = 2;
  for (const [, start, end] of old) {
    kept.push(jpeg.subarray(from, start - 4));
    from = end;
  }
  const parts = [jpeg.subarray(0, 2), ...segments, ...kept, jpeg.subarray(from)];
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((at, part) => (result.set(part, at), at + part.length), 0);
  return result;
}
