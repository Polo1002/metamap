import { describe, expect, it } from 'vitest';
import { identifyFile } from './fileIdentity';

const content = (length: number) => Uint8Array.from({ length }, (_, index) => index % 251);
const fileOf = (bytes: Uint8Array) => ({ size: bytes.length, read: async (start: number, end: number) => bytes.slice(start, end) });

describe('identifyFile', () => {
  // Mêmes valeurs dans src-tauri/src/files.rs : la version web et l'application se comprennent.
  it('donne la même empreinte que l’application Mac', async () => {
    expect(await identifyFile(fileOf(content(1000)))).toBe('5362b7ccabd82b96f2cb8f7704c52f92');
    expect(await identifyFile(fileOf(content(5_000_000)))).toBe('f81b15aad53586a44c89d2f696c40a9b');
  });

  it('ne lit que trois morceaux d’un gros fichier', async () => {
    let read = 0;
    const size = 4_000_000_000;
    const file = { size, read: async (start: number, end: number) => ((read += end - start), new Uint8Array(end - start)) };
    expect(await identifyFile(file)).not.toBeNull();
    expect(read).toBe(3 * 1024 * 1024);
  });

  it('ne dit rien d’un fichier illisible ou coupé', async () => {
    expect(await identifyFile({ size: 10, read: async () => Promise.reject(new Error('disque parti')) })).toBeNull();
    expect(await identifyFile({ size: 10, read: async () => new Uint8Array(3) })).toBeNull();
  });
});
