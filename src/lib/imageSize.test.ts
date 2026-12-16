import { describe, expect, it } from 'vitest';
import { readSizeFromBytes } from './imageSize';

function bytes(...parts: Array<number[] | string>): Uint8Array {
  const flat = parts.flatMap((part) => (typeof part === 'string' ? Array.from(part, (char) => char.charCodeAt(0)) : part));
  return new Uint8Array(flat);
}

const u32be = (value: number) => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const u16be = (value: number) => [(value >>> 8) & 255, value & 255];
const u16le = (value: number) => [value & 255, (value >>> 8) & 255];

describe('readSizeFromBytes', () => {
  it('lit un en-tête PNG', () => {
    const png = bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a], u32be(13), 'IHDR', u32be(2532), u32be(1170), [8, 6, 0, 0, 0]);
    expect(readSizeFromBytes(png)).toEqual({ width: 2532, height: 1170 });
  });

  it('lit un en-tête GIF', () => {
    const gif = bytes('GIF89a', u16le(320), u16le(240), [0, 0, 0]);
    expect(readSizeFromBytes(gif)).toEqual({ width: 320, height: 240 });
  });

  it('trouve le marqueur SOF d’un JPEG après les segments APP', () => {
    const app1 = [0xff, 0xe1, ...u16be(8), 1, 2, 3, 4, 5, 6];
    const sof0 = [0xff, 0xc0, ...u16be(17), 8, ...u16be(3024), ...u16be(4032), 3, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const jpeg = bytes([0xff, 0xd8], app1, sof0);
    expect(readSizeFromBytes(jpeg)).toEqual({ width: 4032, height: 3024 });
  });

  it('lit un WebP étendu (VP8X)', () => {
    const width = 1920 - 1;
    const height = 1080 - 1;
    const webp = bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8X', [10, 0, 0, 0], [0, 0, 0, 0], [width & 255, (width >> 8) & 255, (width >> 16) & 255], [height & 255, (height >> 8) & 255, (height >> 16) & 255]);
    expect(readSizeFromBytes(webp)).toEqual({ width: 1920, height: 1080 });
  });

  it('lit la plus grande boîte « ispe » d’un HEIC découpé en tuiles', () => {
    const ispe = (width: number, height: number) => [...u32be(20), ...Array.from('ispe', (char) => char.charCodeAt(0)), 0, 0, 0, 0, ...u32be(width), ...u32be(height)];
    const heic = bytes(u32be(24), 'ftypheic', [0, 0, 0, 0], 'mif1heic', ispe(512, 512), ispe(4032, 3024), ispe(512, 512));
    expect(readSizeFromBytes(heic)).toEqual({ width: 4032, height: 3024 });
  });

  it('renvoie null pour un format inconnu', () => {
    expect(readSizeFromBytes(bytes('pas une image du tout, vraiment pas'))).toBeNull();
  });
});
