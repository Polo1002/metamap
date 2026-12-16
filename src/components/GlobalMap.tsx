import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import 'leaflet.markercluster';
import { MediaItem } from '../lib/media';
import { X } from 'lucide-react';
import Gallery from './Gallery';
import PreviewModal from './PreviewModal';

interface GlobalMapProps {
  photos: MediaItem[];
  selectionMode: boolean;
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onDeleteMedia: (id: string) => void;
  mapLanguage?: 'fr' | 'en';
  showQualityBadges?: boolean;
  showLocationMissingBadge?: boolean;
  showMetaMissingBadge?: boolean;
}

const fetchPlaceName = async (lat: number, lon: number): Promise<string> => {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}&zoom=10`);
    const data = await res.json();
    return data.name || data.address?.city || data.address?.town || data.address?.village || data.address?.county || "Lieu inconnu";
  } catch (err) {
    return "Lieu inconnu";
  }
};

export default function GlobalMap({ 
  photos, 
  selectionMode, 
  selectedIds, 
  onToggleSelect, 
  onToggleFavorite, 
  onDeleteMedia,
  mapLanguage = 'fr',
  showQualityBadges = true,
  showLocationMissingBadge = true,
  showMetaMissingBadge = true
}: GlobalMapProps) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstance = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<{items: MediaItem[], name: string} | null>(null);
  const [previewIndex, setPreviewIndex] = useState<number>(-1);

  // Update selectedGroup if the global photos array changes (e.g., sort order changed or items deleted)
  useEffect(() => {
    if (selectedGroup) {
      const groupIds = new Set(selectedGroup.items.map(item => item.id));
      const updatedItems = photos.filter(p => groupIds.has(p.id));
      
      let needsUpdate = false;
      if (updatedItems.length !== selectedGroup.items.length) {
        needsUpdate = true;
      } else {
        for (let i = 0; i < updatedItems.length; i++) {
          if (updatedItems[i].id !== selectedGroup.items[i].id) {
            needsUpdate = true;
            break;
          }
        }
      }

      if (needsUpdate) {
        if (updatedItems.length === 0) {
          setSelectedGroup(null);
        } else {
          setSelectedGroup({ ...selectedGroup, items: updatedItems });
        }
      }
    }
  }, [photos]); // Intentionally not including selectedGroup as dependency to avoid infinite loops

  // When photos change, we just need to re-render the markers on the map
  useEffect(() => {
    if (!mapRef.current) return;

    if (!mapInstance.current) {
      mapInstance.current = L.map(mapRef.current, {
        center: [46.2276, 2.2137], // France center roughly
        zoom: 5,
        zoomControl: false,
        minZoom: 2,
        maxBounds: [
          [-90, -180],
          [90, 180]
        ],
        maxBoundsViscosity: 1.0
      });
      L.control.zoom({ position: 'bottomright' }).addTo(mapInstance.current);
    }

    // Update tile layer if mapLanguage changes or on init
    const tileUrl = mapLanguage === 'fr' 
      ? 'https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png'
      : 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
      
    const attribution = mapLanguage === 'fr'
      ? '&copy; <a href="https://www.openstreetmap.fr/">OpenStreetMap France</a> | &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      : '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

    if (tileLayerRef.current) {
      mapInstance.current.removeLayer(tileLayerRef.current);
    }

    tileLayerRef.current = L.tileLayer(tileUrl, {
      attribution: attribution,
      maxZoom: 20,
      noWrap: true
    }).addTo(mapInstance.current);

    const map = mapInstance.current;
    
    // Clear previous marker clusters
    map.eachLayer(layer => {
      // @ts-ignore
      if (layer instanceof L.MarkerClusterGroup) {
        map.removeLayer(layer);
      }
    });

    const bounds = L.latLngBounds([]);
    
    const getMapIconUrl = (item: MediaItem) => {
      if (item.type === 'video') {
         return 'https://images.unsplash.com/photo-1555627230-058f96fb2bd5?auto=format&fit=crop&w=48&q=80'; // Placeholder for complex media
      }
      return URL.createObjectURL(item.file);
    };

    // @ts-ignore
    const markers = L.markerClusterGroup({
      showCoverageOnHover: false,
      maxClusterRadius: 50,
      spiderfyOnMaxZoom: false,
      zoomToBoundsOnClick: false,
      iconCreateFunction: (cluster: any) => {
        const children = cluster.getAllChildMarkers();
        const firstItem = children[0].options.mediaItem;
        const totalItems = children.reduce((sum: number, marker: any) => {
          return sum + (marker.options.mediaItems ? marker.options.mediaItems.length : 1);
        }, 0);
        const html = `<div class="photo-marker" style="background-image: url(${getMapIconUrl(firstItem)})">
          <div class="photo-marker-badge">${totalItems}</div>
        </div>`;
        return L.divIcon({
          html,
          className: 'custom-leaflet-marker',
          iconSize: [48, 48],
          iconAnchor: [24, 24]
        });
      }
    });

    markers.on('clusterclick', async (a: any) => {
      const children = a.layer.getAllChildMarkers();
      const items = children.reduce((acc: MediaItem[], marker: any) => {
        if (marker.options.mediaItems) {
           return acc.concat(marker.options.mediaItems);
        } else if (marker.options.mediaItem) {
           acc.push(marker.options.mediaItem);
        }
        return acc;
      }, []);
      
      const lat = a.layer.getLatLng().lat;
      const lon = a.layer.getLatLng().lng;
      const placeName = await fetchPlaceName(lat, lon);
      setSelectedGroup({ items, name: placeName });
    });

    // We can group identical coordinates first to avoid them expanding individually in markercluster spiderfier
    const exactCoords = new Map<string, MediaItem[]>();
    photos.forEach(p => {
      if (p.lat !== undefined && p.lon !== undefined) {
        const key = `${p.lat},${p.lon}`;
        if (!exactCoords.has(key)) exactCoords.set(key, []);
        exactCoords.get(key)!.push(p);
      }
    });

    exactCoords.forEach((items, key) => {
      const [latStr, lonStr] = key.split(',');
      const lat = parseFloat(latStr);
      const lon = parseFloat(lonStr);
      bounds.extend([lat, lon]);

      const firstItem = items[0];
      const html = `<div class="photo-marker" style="background-image: url(${getMapIconUrl(firstItem)})">
        ${items.length > 1 ? `<div class="photo-marker-badge">${items.length}</div>` : ''}
      </div>`;

      const icon = L.divIcon({
        html,
        className: 'custom-leaflet-marker',
        iconSize: [48, 48],
        iconAnchor: [24, 24]
      });

      const marker = L.marker([lat, lon], { icon, mediaItem: firstItem, mediaItems: items } as any);
      marker.on('click', async () => {
        // Fetch place name
        const placeName = await fetchPlaceName(lat, lon);
        setSelectedGroup({ items, name: placeName });
      });
      markers.addLayer(marker);
    });

    map.addLayer(markers);

    if (exactCoords.size > 0) {
      map.fitBounds(bounds, { padding: [50, 50], maxZoom: 12 });
    }

  }, [photos, mapLanguage]);

  // Clean up Leaflet on true unmount
  useEffect(() => {
    return () => {
      if (mapInstance.current) {
        mapInstance.current.remove();
        mapInstance.current = null;
      }
    };
  }, []);

  return (
    <div className="w-full h-full relative">
      <div ref={mapRef} className="w-full h-full z-0" />
      
      {/* Group Preview Overlay */}
      {selectedGroup && (
        <div className="absolute inset-0 bg-white/95 z-[10] flex flex-col animate-in fade-in duration-200">
          <div className="flex items-center px-6 py-4 border-b border-gray-200 bg-white shrink-0">
            <h2 className="text-xl font-medium text-gray-900 flex-1">
              {selectedGroup.name} ({selectedGroup.items.length} élément{selectedGroup.items.length > 1 ? 's' : ''})
            </h2>
            <button 
              onClick={() => { setSelectedGroup(null); setPreviewIndex(-1); }}
              className="p-2 text-gray-500 hover:text-gray-900 hover:bg-gray-100 rounded-full transition"
            >
              <X className="w-6 h-6" />
            </button>
          </div>
          
          <div className="flex-1 overflow-y-auto p-6">
            <Gallery 
              photos={selectedGroup.items}
              onSelect={(idx) => {
                setPreviewIndex(idx);
              }}
              selectionMode={selectionMode}
              selectedIds={selectedIds}
              onToggleSelect={onToggleSelect}
              showQualityBadges={showQualityBadges}
              showLocationMissingBadge={showLocationMissingBadge}
              showMetaMissingBadge={showMetaMissingBadge}
            />
          </div>
        </div>
      )}

      {/* Isolated Preview Modal */}
      {selectedGroup && previewIndex >= 0 && (
        <PreviewModal 
          media={selectedGroup.items[previewIndex]}
          onClose={() => setPreviewIndex(-1)}
          onNext={() => setPreviewIndex(Math.min(selectedGroup.items.length - 1, previewIndex + 1))}
          onPrev={() => setPreviewIndex(Math.max(0, previewIndex - 1))}
          hasNext={previewIndex < selectedGroup.items.length - 1}
          hasPrev={previewIndex > 0}
          onToggleFavorite={() => onToggleFavorite(selectedGroup.items[previewIndex].id)}
          onDelete={() => {
            onDeleteMedia(selectedGroup.items[previewIndex].id);
            // Also remove from local preview context so it doesn't break
            const newGroup = {
              ...selectedGroup,
              items: selectedGroup.items.filter((_, i) => i !== previewIndex)
            };
            if (newGroup.items.length === 0) {
              setSelectedGroup(null);
              setPreviewIndex(-1);
            } else {
              setSelectedGroup(newGroup);
              setPreviewIndex(Math.min(previewIndex, newGroup.items.length - 1));
            }
          }}
        />
      )}
    </div>
  );
}
