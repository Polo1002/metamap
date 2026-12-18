import { describe, expect, it } from 'vitest';
import type { SourceFile } from '../types';
import { fromNativeInfo } from './metadata';
import { fromBrowserFile } from './mediaFile';

const source = (name: string): SourceFile => ({
  path: `Photos/2024/${name}`,
  file: fromBrowserFile(new File([new Uint8Array(10)], name, { lastModified: Date.UTC(2025, 0, 1) })),
});

describe('fromNativeInfo', () => {
  it('construit une photo avec ses réglages et son lieu', () => {
    const item = fromNativeInfo(source('IMG_0001.HEIC'), {
      width: 3024,
      height: 4032,
      date: '2024:07:14 10:00:00',
      make: 'Apple',
      model: 'iPhone 15 Pro',
      lens: 'iPhone 15 Pro back camera 6.86mm f/1.78',
      lat: 45.764,
      lon: 4.8357,
      fNumber: 1.78,
      exposureTime: 1 / 120,
      focalLength: 6.86,
      iso: 64,
      metadataCount: 52,
    });
    expect(item?.kind).toBe('image');
    expect(item?.hasCaptureDate).toBe(true);
    expect(item?.date.getHours()).toBe(10);
    expect(item?.settings).toEqual(['f/1,8', '1/120 s', '6,9 mm', 'ISO 64']);
    expect([item?.lat, item?.lon]).toEqual([45.764, 4.8357]);
  });

  it('construit une vidéo ; sans dimensions, la page prend le relais', () => {
    const video = fromNativeInfo(source('IMG_0002.MOV'), {
      width: 1080,
      height: 1920,
      date: '2024-07-14T10:00:00+0200',
      duration: 6,
      fps: 30,
      codec: 'HEVC',
      make: 'Apple',
      metadataCount: 16,
    });
    expect(video?.date.toISOString()).toBe('2024-07-14T08:00:00.000Z');
    expect(video?.settings).toEqual(['HEVC', '30 i/s']);
    expect(video?.make).toBe('Apple');
    expect(fromNativeInfo(source('clip.mov'), { width: 0, height: 0, metadataCount: 10 })).toBeNull();
  });

  it('ignore les coordonnées (0, 0) et les dates absurdes', () => {
    const item = fromNativeInfo(source('scan.jpg'), { width: 100, height: 80, lat: 0, lon: 0, date: '0000:00:00 00:00:00', metadataCount: 3 });
    expect(item?.lat).toBeUndefined();
    expect(item?.hasCaptureDate).toBe(false);
  });
});
