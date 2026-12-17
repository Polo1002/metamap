import { useEffect, useRef, useState } from 'react';
import type { MediaItem } from '../types';
import { getThumbnail, peekThumbnail } from '../lib/thumbnails';

/**
 * Adresse de la miniature d'un élément, demandée à son arrivée et abandonnée s'il disparaît.
 * `priority` : plus le nombre est petit, plus la miniature passe tôt dans la file.
 */
export function useThumbnailUrl(item: MediaItem, priority: number): string | null {
  const [url, setUrl] = useState<{ id: string; url: string } | null>(null);
  const priorityRef = useRef(priority);
  useEffect(() => {
    priorityRef.current = priority;
  });

  useEffect(() => {
    if (peekThumbnail(item)) return;
    const controller = new AbortController();
    getThumbnail(item, { signal: controller.signal, priority: () => priorityRef.current }).then((thumbnail) => {
      if (thumbnail && !controller.signal.aborted) setUrl({ id: item.id, url: thumbnail.url });
    });
    return () => controller.abort();
  }, [item]);

  return peekThumbnail(item)?.url ?? (url?.id === item.id ? url.url : null);
}
