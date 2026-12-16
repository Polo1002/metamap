import type { MediaFile } from './mediaFile';

/**
 * Lecture rapide des dimensions d'une image dans son en-tête, sans la décoder.
 * Indispensable pour indexer vite des milliers de captures d'écran PNG, qui n'ont pas de données EXIF.
 */
export interface Size {
  width: number;
  height: number;
}

const HEADER_BYTES = 256 * 1024;

export function readSizeFromBytes(bytes: Uint8Array): Size | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = (offset: number) => bytes[offset];
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));

  // PNG : signature puis bloc IHDR.
  if (bytes.length >= 24 && at(0) === 0x89 && ascii(1, 3) === 'PNG') {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }

  // GIF
  if (bytes.length >= 10 && ascii(0, 3) === 'GIF') {
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }

  // BMP
  if (bytes.length >= 26 && ascii(0, 2) === 'BM') {
    return { width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)) };
  }

  // WebP (VP8, VP8L, VP8X)
  if (bytes.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const chunk = ascii(12, 4);
    if (chunk === 'VP8 ') {
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    }
    if (chunk === 'VP8L') {
      const b0 = at(21), b1 = at(22), b2 = at(23), b3 = at(24);
      return {
        width: 1 + (((b1 & 0x3f) << 8) | b0),
        height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
      };
    }
    if (chunk === 'VP8X') {
      const width = 1 + (at(24) | (at(25) << 8) | (at(26) << 16));
      const height = 1 + (at(27) | (at(28) << 8) | (at(29) << 16));
      return { width, height };
    }
    return null;
  }

  // HEIC / HEIF / AVIF : boîtes « ispe ». Les photos d'iPhone sont découpées en tuiles qui ont chacune
  // leur « ispe » : la plus grande correspond à l'image entière.
  if (bytes.length >= 12 && ascii(4, 4) === 'ftyp') {
    let best: Size | null = null;
    for (let offset = 8; offset + 16 <= bytes.length; offset++) {
      if (at(offset) !== 0x69 || ascii(offset, 4) !== 'ispe') continue;
      const width = view.getUint32(offset + 8);
      const height = view.getUint32(offset + 12);
      if (width > 0 && height > 0 && (!best || width * height > best.width * best.height)) best = { width, height };
    }
    return best;
  }

  // JPEG : on parcourt les segments jusqu'au marqueur SOF.
  if (bytes.length >= 4 && at(0) === 0xff && at(1) === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (at(offset) !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = at(offset + 1);
      if (marker === 0xff) {
        offset += 1;
        continue;
      }
      const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isStartOfFrame) {
        return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
      }
      const length = view.getUint16(offset + 2);
      if (length < 2) return null;
      offset += 2 + length;
    }
  }

  return null;
}

export async function readImageSize(file: Pick<MediaFile, 'read' | 'size'>): Promise<Size | null> {
  try {
    const size = readSizeFromBytes(await file.read(0, Math.min(HEADER_BYTES, file.size)));
    return size && size.width > 0 && size.height > 0 ? size : null;
  } catch {
    return null;
  }
}
