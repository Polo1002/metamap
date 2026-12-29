import { describe, expect, it } from 'vitest';
import { parseCities } from '../places';
import { clockIn, filmingDate } from './filmingDate';

const CITIES = parseCities('Tokyo\tJP\t35690\t139692\t8336\nMiami\tUS\t25774\t-80194\t440', { zones: 'Asia/Tokyo\tJP\t35654\t139745\nAmerica/New_York\tUS\t40714\t-74006' });
const NOW = new Date(2026, 11, 28);
const TOKYO = { lat: 35.68, lon: 139.7 };

describe('filmingDate', () => {
  it('traduit un instant dans l’heure d’un lieu, été comme hiver', () => {
    expect(clockIn('America/New_York', new Date('2026-07-15T02:00:00Z'))).toEqual(new Date(2026, 6, 14, 22));
    expect(clockIn('America/New_York', new Date('2026-01-15T02:00:00Z'))).toEqual(new Date(2026, 0, 14, 21));
    expect(clockIn('Nulle/Part', new Date())).toBeNull();
  });

  it('suit le lieu de la vidéo, puis celui des prises voisines', () => {
    const date = new Date('2026-07-15T16:30:00Z');
    expect(filmingDate('DJI_0001.MP4', { date, ...TOKYO }, [], CITIES, NOW)).toEqual(new Date(2026, 6, 16, 1, 30));
    const sightings = [
      { time: date.getTime() - 20 * 3_600_000, lat: 25.77, lon: -80.19 },
      { time: date.getTime() + 3_600_000, ...TOKYO },
    ];
    expect(filmingDate('DJI_0001.MP4', { date }, sightings, CITIES, NOW)).toEqual(new Date(2026, 6, 16, 1, 30));
    expect(filmingDate('DJI_0001.MP4', { date }, sightings.slice(0, 1), CITIES, NOW)).toEqual(date);
  });

  it('préfère l’heure écrite dans le nom, si elle s’accorde avec la date de la vidéo', () => {
    const date = new Date('2026-07-15T16:30:00Z');
    expect(filmingDate('20260716_012800.mp4', { date }, [], CITIES, NOW)).toEqual(new Date(2026, 6, 16, 1, 28));
    expect(filmingDate('20200101_120000.mp4', { date, ...TOKYO }, [], CITIES, NOW)).toEqual(new Date(2026, 6, 16, 1, 30));
  });

  it('suit la longitude en pleine mer', () => {
    expect(filmingDate('DJI_0001.MP4', { date: new Date('2026-07-15T02:00:00Z'), lat: 30, lon: -45 }, [], CITIES, NOW)).toEqual(new Date(2026, 6, 14, 23));
  });
});
