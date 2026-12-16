import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

// Fix Leaflet's default icon path issues in React
import icon from 'leaflet/dist/images/marker-icon.png';
import iconShadow from 'leaflet/dist/images/marker-shadow.png';

let DefaultIcon = L.icon({
  iconUrl: icon,
  shadowUrl: iconShadow,
  iconSize: [25, 41],
  iconAnchor: [12, 41]
});
L.Marker.prototype.options.icon = DefaultIcon;

interface LeafletMapProps {
  lat: number;
  lon: number;
}

export default function LeafletMap({ lat, lon }: LeafletMapProps) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstance = useRef<L.Map | null>(null);

  useEffect(() => {
    if (!mapRef.current) return;

    if (!mapInstance.current) {
      mapInstance.current = L.map(mapRef.current).setView([lat, lon], 14);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap'
      }).addTo(mapInstance.current);
      
      L.marker([lat, lon]).addTo(mapInstance.current);
    } else {
      mapInstance.current.setView([lat, lon], 14);
      // Remove old markers and add new one
      mapInstance.current.eachLayer((layer) => {
        if (layer instanceof L.Marker) {
          mapInstance.current?.removeLayer(layer);
        }
      });
      L.marker([lat, lon]).addTo(mapInstance.current);
    }

    // Fix map rendering issue when inside a hidden container that becomes visible
    setTimeout(() => {
      mapInstance.current?.invalidateSize();
    }, 100);

    return () => {
      // Don't destroy on unmount to keep it snappy, just update it.
      // But actually, unmounting is fine.
      if (mapInstance.current) {
        mapInstance.current.remove();
        mapInstance.current = null;
      }
    };
  }, [lat, lon]);

  return <div ref={mapRef} className="w-full h-full" />;
}
