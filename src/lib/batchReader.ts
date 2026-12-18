/**
 * Regroupe des demandes une à une en lots : un seul aller-retour vers l'application Mac par lot
 * (lecture des informations de 64 fichiers à la fois, par exemple).
 */
export function createBatchReader<T>(read: (keys: string[]) => Promise<Array<T | null>>, size: number): (key: string) => Promise<T | null> {
  let queue: Array<{ key: string; resolve: (value: T | null) => void }> = [];
  let scheduled = false;

  const flush = () => {
    scheduled = false;
    const batch = queue;
    queue = [];
    if (batch.length === 0) return;
    read(batch.map((entry) => entry.key)).then(
      (values) => batch.forEach((entry, index) => entry.resolve(values[index] ?? null)),
      () => batch.forEach((entry) => entry.resolve(null)),
    );
  };

  return (key) =>
    new Promise((resolve) => {
      queue.push({ key, resolve });
      if (queue.length >= size) flush();
      else if (!scheduled) {
        scheduled = true;
        setTimeout(flush, 0);
      }
    });
}
