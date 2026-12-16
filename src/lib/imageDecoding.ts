import exifr from 'exifr';
import { isHeic } from './files';
import type { MediaFile } from './mediaFile';
import { withTimeout } from './utils';

/**
 * Décodage des images pour l'affichage. Les HEIC (photos d'iPhone) ne sont lisibles nativement
 * que par Safari : ailleurs, on les convertit en JPEG avec heic2any, chargé seulement si besoin.
 */

const HEIC_TIMEOUT_MS = 60_000;

let heicConverter: Promise<typeof import('heic2any').default> | null = null;

function loadHeicConverter() {
  heicConverter ??= import('heic2any').then((module) => module.default);
  return heicConverter;
}

export async function convertHeicToJpeg(file: Blob, quality = 0.9): Promise<Blob> {
  const heic2any = await loadHeicConverter();
  const result = await withTimeout(heic2any({ blob: file, toType: 'image/jpeg', quality }), HEIC_TIMEOUT_MS, 'Conversion HEIC');
  return Array.isArray(result) ? result[0] : result;
}

/** Le navigateur sait-il afficher ce fichier tel quel ? Mémorisé après le premier essai HEIC. */
let nativeHeicSupport: boolean | null = null;

async function canDecodeNatively(file: Blob): Promise<boolean> {
  try {
    const bitmap = await createImageBitmap(file);
    bitmap.close();
    return true;
  } catch {
    return false;
  }
}

/** Version affichable d'un fichier image (le fichier lui-même, ou sa conversion JPEG pour les HEIC). */
export async function getDisplayableImage(file: MediaFile, quality = 0.92): Promise<Blob> {
  const blob = await file.blob();
  if (!isHeic(file.name)) return blob;
  if (nativeHeicSupport === null) nativeHeicSupport = await canDecodeNatively(blob);
  if (nativeHeicSupport) return blob;
  return convertHeicToJpeg(blob, quality);
}

/** Décode une image en la réduisant si possible dès le décodage (moins de mémoire utilisée). */
export async function decodeBitmap(blob: Blob, targetHeight?: number): Promise<ImageBitmap> {
  const base = { imageOrientation: 'from-image' } as unknown as ImageBitmapOptions;
  if (targetHeight) {
    try {
      return await createImageBitmap(blob, { ...base, resizeHeight: targetHeight, resizeQuality: 'medium' });
    } catch {
      // Options de redimensionnement non prises en charge : on décode en taille réelle.
    }
  }
  try {
    return await createImageBitmap(blob, base);
  } catch {
    return createImageBitmap(blob);
  }
}

/** Miniature JPEG intégrée au fichier par l'appareil photo (secours pour TIFF et formats peu lisibles). */
export async function readEmbeddedThumbnail(file: Blob | string): Promise<Blob | null> {
  try {
    const data = await exifr.thumbnail(file);
    if (!data || data.byteLength === 0) return null;
    return new Blob([new Uint8Array(data)], { type: 'image/jpeg' });
  } catch {
    return null;
  }
}
