import L from 'leaflet';
import 'leaflet.markercluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet/dist/leaflet.css';
import { MapPin, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BadgeSettings, MapStyle, MediaItem } from '../types';
import { formatCoordinates, formatCount } from '../lib/format';
import { getCachedPlaceName, reversePlaceName } from '../lib/geocode';
import { sortItems } from '../lib/library';
import { TILE_LAYERS } from '../lib/mapTiles';
import { getThumbnail, peekThumbnail } from '../lib/thumbnails';
import Gallery, { type SelectGesture } from './Gallery';
import { IconButton } from './ui/Button';

interface PlaceGroup {
  lat: number;
  lon: number;
  items: MediaItem[];
}

interface PinOptions extends L.DivIconOptions {
  item: MediaItem;
  count: number;
}

/** Vignette dessinée seulement quand l'épingle apparaît à l'écran : la miniature est calculée à ce moment-là. */
const PhotoPinIcon = (L.DivIcon as unknown as { extend: (props: object) => new (options: PinOptions) => L.DivIcon }).extend({
  createIcon(this: { options: PinOptions }, oldIcon?: HTMLElement) {
    const element = L.DivIcon.prototype.createIcon.call(this, oldIcon);
    element.replaceChildren();
    const { item, count } = this.options;

    const frame = document.createElement('div');
    frame.className = 'photo-pin__frame';
    const image = document.createElement('img');
    image.alt = '';
    const cached = peekThumbnail(item);
    if (cached) image.src = cached.url;
    else
      void getThumbnail(item).then((thumbnail) => {
        if (thumbnail) image.src = thumbnail.url;
      });
    frame.appendChild(image);

    if (count > 1) {
      const badge = document.createElement('span');
      badge.className = 'photo-pin__count';
      badge.textContent = count > 999 ? `${Math.floor(count / 1000)} k` : String(count);
      frame.appendChild(badge);
    }
    element.appendChild(frame);
    element.title = formatCount(count, 'élément');
    return element;
  },
});

const pinIcon = (item: MediaItem, count: number) =>
  new PhotoPinIcon({ item, count, className: 'photo-pin', iconSize: [52, 52], iconAnchor: [26, 61], html: '' });

type PinMarker = L.Marker & { placeGroup?: PlaceGroup };

function groupByPlace(items: MediaItem[]): PlaceGroup[] {
  const groups = new Map<string, PlaceGroup>();
  for (const item of items) {
    if (item.lat === undefined || item.lon === undefined) continue;
    const key = `${item.lat.toFixed(5)},${item.lon.toFixed(5)}`;
    const group = groups.get(key);
    if (group) group.items.push(item);
    else groups.set(key, { lat: item.lat, lon: item.lon, items: [item] });
  }
  return Array.from(groups.values());
}

interface SelectedPlace {
  items: MediaItem[];
  lat: number;
  lon: number;
}

/** Groupe d'épingles : un clic ouvre la liste des photos du groupe au lieu de zoomer. */
function createCluster(map: L.Map, onSelect: (place: SelectedPlace) => void): L.MarkerClusterGroup {
  const cluster = L.markerClusterGroup({
    showCoverageOnHover: false,
    maxClusterRadius: 64,
    spiderfyOnMaxZoom: false,
    zoomToBoundsOnClick: false,
    iconCreateFunction: (group) => {
      const markers = group.getAllChildMarkers() as PinMarker[];
      const count = markers.reduce((sum, marker) => sum + (marker.placeGroup?.items.length ?? 1), 0);
      return pinIcon(markers[0].placeGroup!.items[0], count);
    },
  });
  cluster.on('clusterclick', (event) => {
    const layer = (event as unknown as { layer: L.MarkerCluster }).layer;
    const markers = layer.getAllChildMarkers() as PinMarker[];
    const center = layer.getLatLng();
    onSelect({
      items: sortItems(
        markers.flatMap((marker) => marker.placeGroup?.items ?? []),
        'date-desc',
      ),
      lat: center.lat,
      lon: center.lng,
    });
  });
  map.addLayer(cluster);
  return cluster;
}

function PlaceTitle({ place, enabled }: { place: SelectedPlace; enabled: boolean }) {
  const language = 'fr';
  const cached = getCachedPlaceName(place.lat, place.lon, language);
  const [fetched, setFetched] = useState<{ key: string; name: string | null } | null>(null);
  const key = `${place.lat},${place.lon}`;

  useEffect(() => {
    if (!enabled || cached) return;
    let cancelled = false;
    reversePlaceName(place.lat, place.lon, language).then((name) => {
      if (!cancelled) setFetched({ key, name });
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, cached, place.lat, place.lon, key]);

  const name = cached ?? (fetched?.key === key ? fetched.name : null);
  return (
    <div className="min-w-0">
      <h2 className="truncate font-display text-xl font-semibold tracking-tight">{name ?? (enabled && fetched?.key !== key ? 'Recherche du lieu…' : 'Lieu')}</h2>
      <p className="text-sm text-muted tabular-nums">
        {formatCount(place.items.length, 'élément')}, autour de {formatCoordinates(place.lat, place.lon)}
      </p>
    </div>
  );
}

interface PlacesViewProps {
  items: MediaItem[];
  favorites: ReadonlySet<string>;
  selection: ReadonlySet<string> | null;
  badges: BadgeSettings;
  mapStyle: MapStyle;
  placeNames: boolean;
  onOpen: (items: MediaItem[], item: MediaItem) => void;
  onToggleSelect: (item: MediaItem, gesture: SelectGesture, context: MediaItem[]) => void;
}

export default function PlacesView({ items, favorites, selection, badges, mapStyle, placeNames, onOpen, onToggleSelect }: PlacesViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const clusterRef = useRef<L.MarkerClusterGroup | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const fittedKeyRef = useRef<string | null>(null);
  const [selected, setSelected] = useState<SelectedPlace | null>(null);

  const groups = useMemo(() => groupByPlace(items), [items]);
  const geoKey = `${items.length}:${items[0]?.id ?? ''}:${items[items.length - 1]?.id ?? ''}`;

  // Création de la carte (une seule fois).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const map = L.map(container, {
      center: [46.6, 2.4],
      zoom: 5,
      minZoom: 2,
      // Le regroupement des épingles (markercluster) exige un zoom maximal connu dès sa création.
      maxZoom: 19,
      zoomControl: false,
      worldCopyJump: true,
    });
    L.control.zoom({ position: 'bottomright' }).addTo(map);

    let cluster: L.MarkerClusterGroup;
    try {
      cluster = createCluster(map, setSelected);
    } catch (error) {
      // Sans ce nettoyage, le conteneur resterait « occupé » et la carte ne pourrait plus être recréée.
      map.remove();
      throw error;
    }
    mapRef.current = map;
    clusterRef.current = cluster;

    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(container);

    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      clusterRef.current = null;
      tileRef.current = null;
      fittedKeyRef.current = null;
    };
  }, []);

  // Fond de carte.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const config = TILE_LAYERS[mapStyle];
    tileRef.current?.remove();
    tileRef.current = L.tileLayer(config.url, { attribution: config.attribution, maxZoom: config.maxZoom }).addTo(map);
  }, [mapStyle]);

  // Épingles.
  useEffect(() => {
    const map = mapRef.current;
    const cluster = clusterRef.current;
    if (!map || !cluster) return;
    cluster.clearLayers();
    const markers = groups.map((group) => {
      const marker = L.marker([group.lat, group.lon], { icon: pinIcon(group.items[0], group.items.length), keyboard: true }) as PinMarker;
      marker.placeGroup = group;
      marker.on('click', () => setSelected({ items: sortItems(group.items, 'date-desc'), lat: group.lat, lon: group.lon }));
      return marker;
    });
    cluster.addLayers(markers);

    // On ne recadre la carte que si l'ensemble des photos a changé (pas à chaque favori ajouté).
    if (groups.length > 0 && fittedKeyRef.current !== geoKey) {
      fittedKeyRef.current = geoKey;
      map.fitBounds(L.latLngBounds(groups.map((group) => [group.lat, group.lon])), { padding: [60, 60], maxZoom: 13 });
    }
  }, [groups, geoKey]);

  // Garde le lieu choisi visible quand le panneau latéral réduit la carte.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selected) return;
    const timer = setTimeout(() => {
      map.invalidateSize();
      map.panInside([selected.lat, selected.lon], { padding: [90, 90] });
    }, 50);
    return () => clearTimeout(timer);
  }, [selected]);

  // Le panneau suit les changements de la bibliothèque (corbeille, nouvel import).
  const visibleIds = useMemo(() => new Set(items.map((item) => item.id)), [items]);
  const panelItems = useMemo(() => selected?.items.filter((item) => visibleIds.has(item.id)) ?? [], [selected, visibleIds]);
  const panelGroups = useMemo(() => (panelItems.length > 0 ? [{ key: 'place', label: null, items: panelItems }] : []), [panelItems]);

  return (
    <div className="relative flex h-[calc(100vh-4rem)] overflow-hidden border-t border-line">
      <div ref={containerRef} className="z-0 min-w-0 flex-1" aria-label="Carte des photos" />

      {selected && panelItems.length > 0 && (
        <aside
          aria-label="Photos de ce lieu"
          className="absolute inset-y-0 right-0 z-[500] flex w-full max-w-[440px] animate-slide-in-right flex-col border-l border-line bg-paper shadow-2xl md:relative md:animate-none md:shadow-none"
        >
          <div className="flex shrink-0 items-start gap-3 px-5 pt-4 pb-3">
            <MapPin className="mt-1 size-5 shrink-0 text-pin" />
            <div className="min-w-0 flex-1">
              <PlaceTitle place={{ ...selected, items: panelItems }} enabled={placeNames} />
            </div>
            <IconButton label="Fermer" onClick={() => setSelected(null)}>
              <X />
            </IconButton>
          </div>
          <div className="scrollbar-thin flex-1 overflow-y-auto px-5 pb-6">
            <Gallery
              groups={panelGroups}
              favorites={favorites}
              selection={selection}
              badges={badges}
              rowHeight={120}
              onOpen={(item) => onOpen(panelItems, item)}
              onToggleSelect={(item, gesture) => onToggleSelect(item, gesture, panelItems)}
            />
          </div>
        </aside>
      )}

      {groups.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-[400] flex items-center justify-center p-6">
          <div className="max-w-sm rounded-2xl border border-line bg-surface/95 p-6 text-center shadow-xl">
            <MapPin className="mx-auto mb-3 size-8 text-faint" strokeWidth={1.5} />
            <h2 className="font-display text-xl font-semibold tracking-tight">Aucune photo localisée</h2>
            <p className="mt-2 text-muted">Les photos et vidéos prises avec la localisation activée apparaîtront ici, à l’endroit où elles ont été prises.</p>
          </div>
        </div>
      )}
    </div>
  );
}
