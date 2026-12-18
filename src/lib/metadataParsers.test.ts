import { describe, expect, it } from 'vitest';
import {
  parseExifDate,
  cameraLabel,
  describeCameraSettings,
  isPlausibleDate,
  lensLabel,
  isQuarterTurn,
  isQuarterTurnRotation,
  isScreenshotName,
  isValidCoordinate,
  parseLocation,
  parseVideoDate,
} from './metadataParsers';

describe('parseVideoDate', () => {
  it('lit le format MediaInfo récent « … UTC »', () => {
    expect(parseVideoDate('2024-01-01 12:00:00 UTC')?.toISOString()).toBe('2024-01-01T12:00:00.000Z');
  });

  it('lit l’ancien format « UTC … »', () => {
    expect(parseVideoDate('UTC 2023-07-14 08:30:05')?.toISOString()).toBe('2023-07-14T08:30:05.000Z');
  });

  it('respecte le fuseau des dates Apple (com.apple.quicktime.creationdate)', () => {
    expect(parseVideoDate('2023-05-01T12:00:00+0200')?.toISOString()).toBe('2023-05-01T10:00:00.000Z');
  });

  it('rejette les dates vides ou par défaut (1904, 1970)', () => {
    expect(parseVideoDate('1904-01-01 00:00:00 UTC')).toBeNull();
    expect(parseVideoDate('1970-01-01 00:00:00 UTC')).toBeNull();
    expect(parseVideoDate('')).toBeNull();
    expect(parseVideoDate(undefined)).toBeNull();
    expect(parseVideoDate('pas une date')).toBeNull();
  });
});

describe('parseExifDate', () => {
  it('lit la date EXIF en heure locale, comme exifr', () => {
    const date = parseExifDate('2024:07:14 10:05:09');
    expect(date && [date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()]).toEqual([2024, 6, 14, 10, 5, 9]);
  });

  it('écarte les dates vides ou absurdes', () => {
    expect(parseExifDate('0000:00:00 00:00:00')).toBeNull();
    expect(parseExifDate('    ')).toBeNull();
    expect(parseExifDate(undefined)).toBeNull();
  });
});

describe('isPlausibleDate', () => {
  it('refuse les dates invalides et futures', () => {
    expect(isPlausibleDate(new Date('invalid'))).toBe(false);
    expect(isPlausibleDate(new Date(Date.now() + 30 * 24 * 3600 * 1000))).toBe(false);
    expect(isPlausibleDate('2020-01-01')).toBe(false);
    expect(isPlausibleDate(new Date('2020-01-01'))).toBe(true);
  });
});

describe('parseLocation', () => {
  it('lit le format ISO 6709 des iPhone', () => {
    expect(parseLocation('+48.8566+002.3522+035.000/')).toEqual({ lat: 48.8566, lon: 2.3522 });
    expect(parseLocation('-33.8688+151.2093/')).toEqual({ lat: -33.8688, lon: 151.2093 });
  });

  it('lit la forme lisible de MediaInfo', () => {
    expect(parseLocation('48.856598°N 2.352188°E')).toEqual({ lat: 48.856598, lon: 2.352188 });
    expect(parseLocation('40.7128°N 74.0060°W')).toEqual({ lat: 40.7128, lon: -74.006 });
  });

  it('ignore les valeurs absentes ou impossibles', () => {
    expect(parseLocation(undefined)).toBeNull();
    expect(parseLocation('+00.0000+000.0000/')).toBeNull();
    expect(parseLocation('+95.0000+010.0000/')).toBeNull();
  });
});

describe('isValidCoordinate', () => {
  it('écarte (0, 0) et les valeurs hors limites', () => {
    expect(isValidCoordinate(0, 0)).toBe(false);
    expect(isValidCoordinate(91, 0)).toBe(false);
    expect(isValidCoordinate(45, 181)).toBe(false);
    expect(isValidCoordinate(Number.NaN, 2)).toBe(false);
    expect(isValidCoordinate(45.76, 4.83)).toBe(true);
  });
});

describe('orientation', () => {
  it('reconnaît les quarts de tour EXIF (numériques ou traduits)', () => {
    expect(isQuarterTurn(6)).toBe(true);
    expect(isQuarterTurn(8)).toBe(true);
    expect(isQuarterTurn(1)).toBe(false);
    expect(isQuarterTurn(3)).toBe(false);
    expect(isQuarterTurn('Rotate 90 CW')).toBe(true);
    expect(isQuarterTurn('Horizontal (normal)')).toBe(false);
  });

  it('reconnaît les rotations vidéo', () => {
    expect(isQuarterTurnRotation('90.000')).toBe(true);
    expect(isQuarterTurnRotation(-90)).toBe(true);
    expect(isQuarterTurnRotation('180.000')).toBe(false);
    expect(isQuarterTurnRotation(undefined)).toBe(false);
  });
});

describe('réglages et appareil', () => {
  it('décrit les réglages de prise de vue', () => {
    expect(describeCameraSettings({ FNumber: 1.8, ExposureTime: 1 / 120, FocalLength: 4.2, ISO: 50 })).toEqual(['f/1,8', '1/120 s', '4,2 mm', 'ISO 50']);
    expect(describeCameraSettings({ ExposureTime: 2 })).toEqual(['2 s']);
    expect(describeCameraSettings({})).toEqual([]);
  });

  it('évite les marques en double', () => {
    expect(cameraLabel('Apple', 'iPhone 14 Pro')).toBe('Apple iPhone 14 Pro');
    expect(cameraLabel('Canon', 'Canon EOS R6')).toBe('Canon EOS R6');
    expect(cameraLabel(undefined, 'Pixel 8')).toBe('Pixel 8');
    expect(cameraLabel()).toBeUndefined();
  });

  it('repère les captures d’écran', () => {
    expect(isScreenshotName('Screenshot_20240101-101010.png')).toBe(true);
    expect(isScreenshotName('Capture d’écran 2024-01-01 à 10.10.10.png')).toBe(true);
    expect(isScreenshotName("Capture d'écran (12).png")).toBe(true);
    expect(isScreenshotName('IMG_0001.HEIC')).toBe(false);
  });
});

describe('lensLabel', () => {
  it('retire le modèle et traduit les caméras d’iPhone', () => {
    expect(lensLabel('iPhone 8 back camera 6.86mm f/1.78', 'iPhone 8')).toBe('Caméra arrière 6,86 mm f/1,78');
    expect(lensLabel('iPhone 15 Pro back triple camera 6.765mm f/1.78', 'iPhone 15 Pro')).toBe('Triple caméra arrière 6,765 mm f/1,78');
    expect(lensLabel('iPhone 13 Pro front TrueDepth camera 2.71mm f/2.2', 'iPhone 13 Pro')).toBe('Caméra TrueDepth avant 2,71 mm f/2,2');
  });

  it('garde les autres objectifs, nombres à la française', () => {
    expect(lensLabel('FE 24-70mm F2.8 GM', 'ILCE-7M3')).toBe('FE 24-70 mm F2.8 GM');
    expect(lensLabel('  ', 'X')).toBeUndefined();
    expect(lensLabel(undefined)).toBeUndefined();
  });
});

