import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';
import type { MapStyle } from '../../types';
import { TILE_LAYERS } from '../../lib/mapTiles';

interface LocationMapProps {
  lat: number;
  lon: number;
  mapStyle: MapStyle;
}

/** Petite carte du lieu de prise de vue, dans le panneau d'informations. */
export default function LocationMap({ lat, lon, mapStyle }: LocationMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const tiles = TILE_LAYERS[mapStyle];
    const map = L.map(container, { zoomControl: false, attributionControl: true, scrollWheelZoom: 'center' });
    L.tileLayer(tiles.url, { attribution: tiles.attribution, maxZoom: tiles.maxZoom }).addTo(map);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    mapRef.current = map;

    // La carte est créée pendant l'ouverture animée du panneau : on recalcule sa taille ensuite.
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(container);

    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, [mapStyle]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setView([lat, lon], 14);
    markerRef.current?.remove();
    markerRef.current = L.marker([lat, lon], {
      icon: L.divIcon({ className: 'photo-pin', html: '<div class="location-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
      keyboard: false,
    }).addTo(map);
  }, [lat, lon, mapStyle]);

  return <div ref={containerRef} className="size-full" />;
}
