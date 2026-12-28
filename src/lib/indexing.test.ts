import { describe, expect, it, vi } from 'vitest';
import type { SourceFile } from '../types';

// Les mesures de vitesse (lib/perf.ts) s'attachent à la fenêtre dès le chargement du module.
vi.hoisted(() => vi.stubGlobal('window', globalThis));

import { indexSources } from './indexing';
import { fromBrowserFile, type MediaFile } from './mediaFile';
import type { CachedRecord } from './metadataCache';

/** En-tête d'un PNG de 3 × 2 pixels : assez pour lire ses dimensions. */
function pngHeader(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, 3);
  view.setUint32(20, 2);
  return bytes;
}

const readable = (path: string, bytes = pngHeader()): SourceFile => ({ path, file: fromBrowserFile(new File([bytes], path.split('/').pop()!, { type: 'image/png' })) });

/** Fichier vu dans la liste du dossier, mais dont le disque a été débranché depuis. */
function gone(path: string): SourceFile {
  const lost = () => Promise.reject(new Error('disque débranché'));
  const { file } = readable(path);
  const broken: MediaFile = { ...file, exifInput: 'inconnu://disque', read: lost, blob: lost };
  return { path, file: broken };
}

async function index(sources: SourceFile[]) {
  const fresh: CachedRecord[] = [];
  const onFailed = vi.fn();
  const result = await indexSources(sources, { signal: new AbortController().signal, reuse: new Map(), cached: new Map(), fresh, onProgress: () => undefined, onFailed });
  return { result, fresh, onFailed };
}

describe('lecture des fichiers d’un dossier', () => {
  it('un fichier devenu illisible n’est ni affiché, ni enregistré avec une fiche vide', async () => {
    const { result, fresh, onFailed } = await index([readable('Carte/a.png'), gone('Carte/b.png')]);
    expect(result.items.map((item) => [item.id, item.width, item.height])).toEqual([['Carte/a.png', 3, 2]]);
    expect(fresh.map((record) => record.key)).toEqual(['Carte/a.png']);
    expect(result.failed).toBe(1);
    expect(onFailed).toHaveBeenCalledOnce();
  });

  it('un fichier lisible au contenu inconnu reste affiché', async () => {
    const { result } = await index([readable('Carte/etrange.png', new Uint8Array(40))]);
    expect(result.items).toHaveLength(1);
    expect(result.failed).toBe(0);
  });
});
