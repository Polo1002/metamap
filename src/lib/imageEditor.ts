import type { MediaFile } from './mediaFile';
import type { Area } from 'react-easy-crop';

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

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',');
  const mime = header.match(/data:(.*?);/)?.[1] ?? 'image/jpeg';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/**
 * Recopie les métadonnées EXIF d'un JPEG d'origine dans la copie retouchée.
 * L'orientation est remise à « normale » (l'image exportée est déjà tournée) et la miniature
 * intégrée, devenue fausse, est retirée.
 */
export async function copyExif(original: MediaFile, edited: Blob, size: { width: number; height: number }): Promise<Blob> {
  const isJpeg = original.type === 'image/jpeg' || /\.(jpe?g|jfif)$/i.test(original.name);
  if (!isJpeg) return edited;
  try {
    const { default: piexif } = await import('piexifjs');
    const exif = piexif.load(await blobToDataUrl(await original.blob()));
    exif['0th'] = { ...exif['0th'], [piexif.ImageIFD.Orientation]: 1 };
    exif.Exif = { ...exif.Exif, [piexif.ExifIFD.PixelXDimension]: size.width, [piexif.ExifIFD.PixelYDimension]: size.height };
    exif['1st'] = {};
    exif.thumbnail = null;
    const result = piexif.insert(piexif.dump(exif), await blobToDataUrl(edited));
    return dataUrlToBlob(result);
  } catch (error) {
    console.warn('Métadonnées EXIF non recopiées', error);
    return edited;
  }
}
