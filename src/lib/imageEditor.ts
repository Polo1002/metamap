import type { Area } from 'react-easy-crop';
import type { MediaItem } from '../types';
import { adaptExifBlock, adaptXmp, buildExifBlock, insertMetadata, readExifBlock, readIptc, readXmp } from './exifBlock';

export interface Adjustments {
  rotation: number;
  brightness: number;
  contrast: number;
  saturation: number;
}

export const DEFAULT_ADJUSTMENTS: Adjustments = { rotation: 0, brightness: 100, contrast: 100, saturation: 100 };

export const filterCss = ({ brightness, contrast, saturation }: Adjustments) =>
  `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    // Image lue sur le disque par l'application Mac (autre origine) : nécessaire pour l'exporter depuis un canevas.
    if (!/^(blob|data):/.test(url)) image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Image illisible'));
    image.src = url;
  });
}

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Export impossible'))), 'image/jpeg', quality),
  );
}

/**
 * Applique rotation, réglages et recadrage, puis exporte en JPEG.
 * `crop` est exprimé dans le repère de l'image tournée, comme le fournit react-easy-crop.
 */
export async function renderEditedImage(imageUrl: string, crop: Area, adjustments: Adjustments, quality = 0.92): Promise<Blob> {
  const image = await loadImage(imageUrl);
  const radians = (adjustments.rotation * Math.PI) / 180;
  const sin = Math.abs(Math.sin(radians));
  const cos = Math.abs(Math.cos(radians));
  const boxWidth = Math.round(image.naturalWidth * cos + image.naturalHeight * sin);
  const boxHeight = Math.round(image.naturalWidth * sin + image.naturalHeight * cos);

  const rotated = document.createElement('canvas');
  rotated.width = boxWidth;
  rotated.height = boxHeight;
  const rotatedContext = rotated.getContext('2d');
  if (!rotatedContext) throw new Error('Canvas indisponible');
  rotatedContext.translate(boxWidth / 2, boxHeight / 2);
  rotatedContext.rotate(radians);
  rotatedContext.filter = filterCss(adjustments);
  rotatedContext.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);

  const output = document.createElement('canvas');
  output.width = Math.max(1, Math.round(crop.width));
  output.height = Math.max(1, Math.round(crop.height));
  const outputContext = output.getContext('2d');
  if (!outputContext) throw new Error('Canvas indisponible');
  outputContext.fillStyle = '#ffffff';
  outputContext.fillRect(0, 0, output.width, output.height);
  outputContext.drawImage(rotated, Math.round(crop.x), Math.round(crop.y), output.width, output.height, 0, 0, output.width, output.height);

  const blob = await toBlob(output, quality);
  rotated.width = rotated.height = 0;
  output.width = output.height = 0;
  return blob;
}

/**
 * Métadonnées de l'original dans la copie retouchée : EXIF, légende et mots-clés (voir exifBlock.ts).
 * Si le bloc EXIF ne peut pas être repris, la date, l'appareil et la position connus sont écrits.
 */
export async function copyMetadata(item: MediaItem, edited: Blob, size: { width: number; height: number }): Promise<Blob> {
  const original = new Uint8Array(await (await item.file.blob()).arrayBuffer());
  const block = readExifBlock(original);
  const exif = (block && adaptExifBlock(block, size)) ?? buildExifBlock(item);
  const xmp = readXmp(original);
  const result = insertMetadata(new Uint8Array(await edited.arrayBuffer()), { exif, xmp: xmp && adaptXmp(xmp), iptc: readIptc(original) });
  return new Blob([result as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' });
}
