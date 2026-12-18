/// <reference lib="webworker" />
/**
 * Version web : vignettes des photos fabriquées hors de la page. Décodage, réduction et
 * compression JPEG ne bloquent plus le défilement.
 */

export interface ThumbnailJob {
  id: number;
  file: Blob;
  /** Hauteur connue de l'image (orientation appliquée) ; 0 si inconnue. */
  knownHeight: number;
  targetHeight: number;
  maxWidth: number;
}

export type ThumbnailJobResult = { id: number; blob: Blob; width: number; height: number } | { id: number; error: string };

async function decode(file: Blob, resizeHeight: number | undefined): Promise<ImageBitmap> {
  const base = { imageOrientation: 'from-image' } as ImageBitmapOptions;
  if (resizeHeight) {
    try {
      return await createImageBitmap(file, { ...base, resizeHeight, resizeQuality: 'medium' });
    } catch {
      // Redimensionnement au décodage non pris en charge : décodage en taille réelle.
    }
  }
  return createImageBitmap(file, base);
}

async function render(job: ThumbnailJob): Promise<ThumbnailJobResult> {
  const bitmap = await decode(job.file, job.knownHeight > job.targetHeight ? job.targetHeight : undefined);
  try {
    let scale = Math.min(1, job.targetHeight / bitmap.height);
    if (bitmap.width * scale > job.maxWidth) scale = job.maxWidth / bitmap.width;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Canevas indisponible');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
    return { id: job.id, blob, width, height };
  } finally {
    bitmap.close();
  }
}

self.onmessage = (event: MessageEvent<ThumbnailJob>) => {
  render(event.data).then(
    (result) => self.postMessage(result),
    (error: unknown) => self.postMessage({ id: event.data.id, error: error instanceof Error ? error.message : String(error) }),
  );
};
