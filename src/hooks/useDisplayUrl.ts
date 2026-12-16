import { useEffect, useState } from 'react';
import type { MediaItem } from '../types';
import { getDisplayableImage } from '../lib/imageDecoding';

export type DisplayState = { status: 'loading' } | { status: 'ready'; url: string } | { status: 'error' };

/**
 * Adresse affichable du fichier en taille réelle. Dans l'application Mac, le fichier est lu
 * directement sur le disque (HEIC compris). Dans le navigateur, on crée une adresse provisoire
 * (après conversion des HEIC si nécessaire), libérée automatiquement.
 */
export function useDisplayUrl(item: MediaItem | null): DisplayState {
  const [state, setState] = useState<{ key: string; value: DisplayState } | null>(null);
  const key = item ? `${item.id}|${item.lastModified}` : '';
  const directUrl = item?.file.directUrl ?? null;

  useEffect(() => {
    if (!item || directUrl) return;
    let cancelled = false;
    let url: string | null = null;

    const load = async () => {
      try {
        const blob = item.kind === 'image' ? await getDisplayableImage(item.file) : await item.file.blob();
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setState({ key, value: { status: 'ready', url } });
      } catch (error) {
        console.warn(`Affichage impossible : ${item.id}`, error);
        if (!cancelled) setState({ key, value: { status: 'error' } });
      }
    };
    void load();

    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [item, key, directUrl]);

  if (!item) return { status: 'error' };
  if (directUrl) return { status: 'ready', url: directUrl };
  return state?.key === key ? state.value : { status: 'loading' };
}
