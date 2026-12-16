import type { MapStyle } from '../types';

export interface TileLayerConfig {
  label: string;
  url: string;
  attribution: string;
  maxZoom: number;
  language: string;
}

const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">Contributeurs OpenStreetMap</a>';

export const TILE_LAYERS: Record<MapStyle, TileLayerConfig> = {
  fr: {
    label: 'OpenStreetMap France (noms en français)',
    url: 'https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png',
    attribution: `${OSM_ATTRIBUTION}, fond <a href="https://www.openstreetmap.fr/" target="_blank" rel="noreferrer">OSM France</a>`,
    maxZoom: 20,
    language: 'fr',
  },
  osm: {
    label: 'OpenStreetMap standard (noms locaux)',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: OSM_ATTRIBUTION,
    maxZoom: 19,
    language: 'fr',
  },
};

export function openStreetMapUrl(lat: number, lon: number, zoom = 15) {
  return `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lon.toFixed(6)}#map=${zoom}/${lat.toFixed(5)}/${lon.toFixed(5)}`;
}
