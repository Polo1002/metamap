import { describe, expect, it, vi } from 'vitest';
import { createBatchReader } from './batchReader';

describe('createBatchReader', () => {
  it('regroupe les demandes en lots et rend chaque résultat à son demandeur', async () => {
    const read = vi.fn(async (paths: string[]) => paths.map((path) => (path.endsWith('.mkv') ? null : { width: path.length, height: 1, metadataCount: 0 })));
    const reader = createBatchReader(read, 3);
    const results = await Promise.all(['a.jpg', 'bb.jpg', 'ccc.jpg', 'd.mkv', 'eeeee.jpg'].map(reader));
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0][0]).toEqual(['a.jpg', 'bb.jpg', 'ccc.jpg']);
    expect(results.map((info) => info?.width ?? null)).toEqual([5, 6, 7, null, 9]);
  });

  it('rend null à tout le lot si la lecture échoue', async () => {
    const reader = createBatchReader(() => Promise.reject(new Error('refusé')), 8);
    expect(await Promise.all([reader('a.jpg'), reader('b.jpg')])).toEqual([null, null]);
  });
});
