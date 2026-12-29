import { describe, expect, it } from 'vitest';
import { clockFromName, dateFromName, describedPhoto, familyOf, isCompanion, safeFolderText } from './fileNames';

const NOW = new Date(2026, 11, 28);
const at = (name: string) => {
  const date = dateFromName(name, NOW);
  return date && `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()} ${date.getHours()}:${date.getMinutes()}`;
};

describe('dateFromName', () => {
  it('lit la date des téléphones et des applications', () => {
    expect(at('20240714_101500.jpg')).toBe('2024-7-14 10:15');
    expect(at('IMG_20240714_101500.jpg')).toBe('2024-7-14 10:15');
    expect(at('PXL_20240714_101500123.MP.jpg')).toBe('2024-7-14 10:15');
    expect(at('IMG-20240714-WA0001.jpg')).toBe('2024-7-14 12:0');
    expect(at('Screenshot_20240714-101500_Chrome.jpg')).toBe('2024-7-14 10:15');
    expect(at('dji_fly_20240714_101500_12_1720944900000_photo.jpg')).toBe('2024-7-14 10:15');
    expect(at('Capture d’écran 2024-07-14 à 10.15.00.png')).toBe('2024-7-14 10:15');
    expect(at('Capture d’écran 2024-07-14 à 10.15.00.png'.normalize('NFD'))).toBe('2024-7-14 10:15');
    expect(at('WhatsApp Image 2024-07-14 at 10.15.00.jpeg')).toBe('2024-7-14 10:15');
  });

  it('ne prend pas un numéro pour une date', () => {
    for (const name of ['IMG_0001.JPG', 'DSC00001.JPG', 'DJI_0001.MP4', 'Snapchat-1234567890.jpg', 'FB_IMG_1720944900000.jpg', '20241399_101500.jpg', '20240230.jpg', '12345678.jpg', '20990101.jpg']) {
      expect(at(name)).toBeNull();
    }
  });
});

describe('clockFromName', () => {
  it('ne garde que les heures locales écrites par le téléphone', () => {
    expect(clockFromName('20250714_201500.mp4', NOW)).toEqual(new Date(2025, 6, 14, 20, 15, 0));
    expect(clockFromName('PXL_20250714_201500123.mp4', NOW)).toBeNull();
    expect(clockFromName('VID-20250714-WA0002.mp4', NOW)).toBeNull();
    expect(clockFromName('DJI_0001.MP4', NOW)).toBeNull();
  });
});

describe('fichiers liés', () => {
  it('réunit les fichiers d’une même prise', () => {
    const same = (...names: string[]) => expect(new Set(names.map(familyOf)).size, names.join(', ')).toBe(1);
    same('IMG_0001.HEIC', 'IMG_0001.MOV', 'IMG_0001.AAE', 'IMG_E0001.JPG', 'IMG_O0001.AAE', 'img_0001.xmp', 'IMG_0001.HEIC.xmp');
    same('DSC00001.ARW', 'DSC00001.JPG', 'DSC00001.JPG.xmp');
    same('DJI_0001.MP4', 'DJI_0001.SRT', 'DJI_0001.LRF');
    same('GH010001.MP4', 'GL010001.LRV', 'GH010001.THM');
    same('PXL_20240714_101500123.MP.jpg', 'PXL_20240714_101500123.MP', 'PXL_20240714_101500123.MP~2.jpg', 'PXL_20240714_101500123.MP~2', 'PXL_20240714_101500123.jpg.supplemental-metadata.json');
    same('IMG_0001.JPG', 'IMG_0001-modifié.JPG', 'IMG_0001.JPG.supplemental-metadata.json', 'IMG_0001.JPG.supplemental-meta.json', 'IMG_0001.JPG.json');
    same('Été.jpg', 'Été.jpg'.normalize('NFD'));
  });

  it('distingue deux photos différentes', () => {
    expect(familyOf('IMG_0001.JPG')).not.toBe(familyOf('IMG_0002.JPG'));
    expect(familyOf('IMG_0001.JPG')).not.toBe(familyOf('IMG_0001(1).JPG'));
    expect(familyOf('IMG_0001(1).JPG')).toBe(familyOf('IMG_0001.JPG.supplemental-metadata(1).json'));
  });

  it('ne prend pas un fichier de projet pour une information sur une photo', () => {
    expect(describedPhoto('IMG_0001.JPG.supplemental-m.json')).toBe('IMG_0001.JPG');
    expect(describedPhoto('package.json')).toBeNull();
    expect(describedPhoto('tsconfig.app.json')).toBeNull();
    const families = new Set([familyOf('DJI_0001.MP4')]);
    expect(isCompanion('DJI_0001.SRT', families)).toBe(true);
    expect(isCompanion('PXL_20240714_101500123.MP~2', families)).toBe(true);
    expect(isCompanion('Film.srt', families)).toBe(false);
    expect(isCompanion('package.json', families)).toBe(false);
    expect(isCompanion('facture.pdf', families)).toBe(false);
  });
});

describe('safeFolderText', () => {
  it('ne garde que ce que Mac, Windows et un NAS acceptent', () => {
    expect(safeFolderText('Noël : chez Zoé / Léo ?')).toBe('Noël chez Zoé Léo');
    expect(safeFolderText('Album (<2010)')).toBe('Album ( 2010)');
    expect(safeFolderText('..fin. ')).toBe('fin');
    expect(safeFolderText('Été'.normalize('NFD'))).toBe('Été'.normalize('NFC'));
    expect(safeFolderText('x'.repeat(300))).toHaveLength(80);
  });
});
