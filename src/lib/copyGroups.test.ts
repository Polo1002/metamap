import { describe, expect, it } from 'vitest';
import { planCopy } from './copyGroups';

describe('planCopy', () => {
  const names = ['IMG_1.HEIC', 'IMG_1.MOV', 'IMG_1.AAE', 'IMG_1.CR2', 'IMG_2.JPG', 'IMG_2.JPG.xmp', 'IMG_20.JPG', 'IMG_20.xmp', 'liste.txt'];
  const plan = (...paths: string[]) => planCopy(paths, new Map([['/P', names]]));

  it('joint à une photo les fichiers qui la décrivent', () => {
    const { groups, companions } = plan('/P/IMG_1.HEIC', '/P/IMG_2.JPG');
    expect(groups).toEqual([['/P/IMG_1.HEIC', '/P/IMG_1.AAE'], ['/P/IMG_2.JPG', '/P/IMG_2.JPG.xmp']]);
    expect([...companions]).toEqual(['/P/IMG_1.AAE', '/P/IMG_2.JPG.xmp']);
  });

  it('réunit une photo et sa vidéo choisies toutes les deux', () => {
    expect(plan('/P/IMG_1.HEIC', '/P/IMG_1.MOV').groups).toEqual([['/P/IMG_1.HEIC', '/P/IMG_1.MOV', '/P/IMG_1.AAE']]);
  });

  it('ne lie pas les fichiers de deux dossiers', () => {
    expect(plan('/Q/IMG_1.JPG').groups).toEqual([['/Q/IMG_1.JPG']]);
  });
});
