import piexif from 'piexifjs';
import { describe, expect, it } from 'vitest';
import { adaptExifBlock, buildExifBlock, insertMetadata, readExifBlock, readIptc, readXmp } from './exifBlock';

const bytesOf = (text: string) => Uint8Array.from(text, (letter) => letter.charCodeAt(0));
const textOf = (bytes: Uint8Array) => Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
const join = (...parts: Array<Uint8Array | number[]>) => Uint8Array.from(parts.flatMap((part) => [...part]));
const u16 = (value: number) => [value >> 8, value & 255];
const u32 = (value: number) => [...u16(value >>> 16), ...u16(value & 65535)];
const box = (type: string, ...parts: Array<Uint8Array | number[]>) => {
  const body = join(...parts);
  return join(u32(body.length + 8), bytesOf(type), body);
};

/** Photo tournée, avec notes du fabricant, fuseau et miniature. */
const THUMBNAIL = textOf(join([0xff, 0xd8, 0xff, 0xdb, 0, 4, 1, 2, 0xff, 0xda, 0, 2], new Uint8Array(40).fill(7), [0xff, 0xd9]));
const TIFF = bytesOf(
  piexif.dump({
    '0th': { [piexif.ImageIFD.Make]: 'Apple', [piexif.ImageIFD.Orientation]: 6 },
    Exif: { [piexif.ExifIFD.DateTimeOriginal]: '2024:07:14 10:15:00', [piexif.ExifIFD.MakerNote]: 'notes du fabricant', [piexif.ExifIFD.PixelXDimension]: 4032, [piexif.ExifIFD.PixelYDimension]: 3024 },
    GPS: { [piexif.GPSIFD.GPSLatitudeRef]: 'N', [piexif.GPSIFD.GPSLatitude]: [[45, 1], [45, 1], [50, 1]] },
    Interop: {},
    '1st': { [piexif.ImageIFD.Compression]: 6 },
    thumbnail: THUMBNAIL,
  }),
).slice(6);
const read = (block: Uint8Array) => piexif.load(`Exif\0\0${textOf(block)}`);

const JFIF = join([0xff, 0xe0], u16(16), bytesOf('JFIF\0'), [1, 1, 0, 0, 1, 0, 1, 0, 0]);
const IMAGE = [0xff, 0xda, 0, 2, 9, 9, 0xff, 0xe1, 0, 4, 0xff, 0xd9];
const jpeg = (...segments: Uint8Array[]) => join([0xff, 0xd8], JFIF, ...segments, IMAGE);
const app1 = (header: string, data: Uint8Array) => join([0xff, 0xe1], u16(2 + header.length + data.length), bytesOf(header), data);

describe('readExifBlock', () => {
  it('lit le bloc des JPEG, PNG et WebP', () => {
    const png = join([0x89], bytesOf('PNG\r\n\x1a\n'), u32(13), bytesOf('IHDR'), new Uint8Array(17), u32(TIFF.length), bytesOf('eXIf'), TIFF, u32(0));
    const little = (value: number) => u32(value).reverse();
    const webp = join(bytesOf('RIFF'), little(0), bytesOf('WEBP'), bytesOf('VP8 '), little(3), [1, 2, 3, 0], bytesOf('EXIF'), little(TIFF.length + 6), bytesOf('Exif\0\0'), TIFF);
    for (const file of [jpeg(app1('Exif\0\0', TIFF)), png, webp]) expect(readExifBlock(file)).toEqual(TIFF);
  });

  it('lit le bloc et la légende des HEIC, en un ou deux morceaux', () => {
    const exif = join(u32(6), bytesOf('Exif\0\0'), TIFF);
    const xmp = bytesOf('<x:xmpmeta/>');
    const payload = join(exif, xmp);
    const infe = (id: number, type: string) => box('infe', [2, 0, 0, 0], u16(id), u16(0), bytesOf(type), [0]);
    const heic = (start: number) => {
      const half = 100;
      const meta = box(
        'meta',
        [0, 0, 0, 0],
        box('hdlr', new Uint8Array(20)),
        box('iinf', [0, 0, 0, 0], u16(3), infe(1, 'hvc1'), infe(7, 'Exif'), infe(8, 'mime\0application/rdf+xml')),
        box('iloc', [1, 0, 0, 0], u16(0x4400), u16(3), u16(1), u16(0), u16(0), u16(1), u32(0), u32(5), u16(7), u16(0), u16(0), u16(2), u32(start), u32(half), u32(start + half), u32(exif.length - half), u16(8), u16(0), u16(0), u16(1), u32(start + exif.length), u32(xmp.length)),
      );
      return [join(box('ftyp', bytesOf('heic')), meta), payload] as const;
    };
    const length = heic(0)[0].length;
    const [head, data] = heic(length + 8);
    expect(readExifBlock(join(head, box('mdat', data)))).toEqual(TIFF);
    expect(readXmp(join(head, box('mdat', data)))).toBe('<x:xmpmeta/>');
  });

  it('ne trouve rien dans un fichier sans EXIF ou abîmé', () => {
    expect(readExifBlock(jpeg())).toBeNull();
    expect(readExifBlock(jpeg(app1('Exif\0\0', bytesOf('n’importe quoi'))))).toBeNull();
    expect(readExifBlock(join(box('ftyp', bytesOf('heic')), box('meta', [0, 0, 0, 0], [0, 0, 1])))).toBeNull();
    expect(readExifBlock(new Uint8Array(0))).toBeNull();
  });
});

describe('adaptExifBlock', () => {
  const adapted = adaptExifBlock(TIFF, { width: 800, height: 600 })!;

  it('garde tout, sauf les dimensions, l’orientation et la miniature', () => {
    const exif = read(adapted);
    const before = read(TIFF);
    expect(exif['0th'][piexif.ImageIFD.Orientation]).toBe(1);
    expect(exif.Exif[piexif.ExifIFD.PixelXDimension]).toBe(800);
    expect(exif.Exif[piexif.ExifIFD.PixelYDimension]).toBe(600);
    for (const tag of [piexif.ExifIFD.DateTimeOriginal, piexif.ExifIFD.MakerNote]) expect(exif.Exif[tag]).toEqual(before.Exif[tag]);
    expect(exif['0th'][piexif.ImageIFD.Make]).toBe('Apple');
    expect(exif.GPS).toEqual(before.GPS);
  });

  it('ne laisse aucune trace de l’ancienne image', () => {
    expect(textOf(TIFF)).toContain(THUMBNAIL.slice(0, 20));
    expect(textOf(adapted)).not.toContain('\x07\x07\x07\x07');
    expect(read(adapted).thumbnail).toBeNull();
  });

  it('refuse un bloc tronqué', () => {
    expect(adaptExifBlock(TIFF.slice(0, 40), { width: 1, height: 1 })).toBeNull();
  });
});

describe('buildExifBlock', () => {
  const known = { date: new Date(2024, 6, 14, 10, 15, 0), hasCaptureDate: true, make: 'Samsung', model: 'Galaxy S23', lens: 'Téléobjectif', lat: -33.8568, lon: 151.2153 };

  it('écrit la date, l’appareil et la position connus', () => {
    const exif = read(buildExifBlock(known)!);
    expect(exif['0th'][piexif.ImageIFD.Model]).toBe('Galaxy S23');
    expect(exif.Exif[piexif.ExifIFD.DateTimeOriginal]).toBe('2024:07:14 10:15:00');
    expect(exif.Exif[piexif.ExifIFD.LensModel]).toBe('Teleobjectif');
    expect(exif.GPS[piexif.GPSIFD.GPSLatitudeRef]).toBe('S');
    const [degrees, minutes, seconds] = exif.GPS[piexif.GPSIFD.GPSLatitude] as number[][];
    expect(degrees[0] + minutes[0] / 60 + seconds[0] / seconds[1] / 3600).toBeCloseTo(33.8568, 5);
  });

  it('n’invente rien', () => {
    expect(buildExifBlock({ date: new Date(), hasCaptureDate: false })).toBeNull();
    expect(read(buildExifBlock({ ...known, manualPlace: true })!).GPS).toEqual({});
  });
});

describe('insertMetadata', () => {
  it('remplace les métadonnées sans toucher à l’image', () => {
    const file = insertMetadata(jpeg(app1('Exif\0\0', TIFF)), { exif: adaptExifBlock(TIFF, { width: 8, height: 6 }), xmp: '<x/>' });
    expect(readXmp(file)).toBe('<x/>');
    expect(read(readExifBlock(file)!).Exif[piexif.ExifIFD.PixelXDimension]).toBe(8);
    expect(textOf(file).split('Exif\0\0')).toHaveLength(2);
    expect([...file.slice(-IMAGE.length)]).toEqual(IMAGE);
    expect([...insertMetadata(jpeg(), {})]).toEqual([...jpeg()]);
  });

  it('garde la légende IPTC, sans la miniature rangée à côté', () => {
    const resource = (id: number, data: Uint8Array) => join(bytesOf('8BIM'), u16(id), [0, 0], u32(data.length), data, data.length % 2 ? [0] : []);
    const caption = resource(0x0404, bytesOf('\x1c\x02\x78\0\x05Plage'));
    const block = join(bytesOf('Photoshop 3.0\0'), resource(0x040c, bytesOf('vieille miniature')), caption);
    const original = jpeg(join([0xff, 0xed], u16(block.length + 2), block));
    const copy = insertMetadata(jpeg(), { iptc: readIptc(original) });
    expect(textOf(copy)).toContain('Plage');
    expect(textOf(copy)).not.toContain('miniature');
    expect(readIptc(copy)).toEqual(readIptc(original));
    expect(readIptc(jpeg())).toBeNull();
  });
});
