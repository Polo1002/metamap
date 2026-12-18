import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { History, MapPin, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MapStyle, MediaItem } from '../types';
import { formatCoordinates } from '../lib/format';
import { formatGap, searchCities, suggestPlaces, type ManualPlace } from '../lib/manualPlaces';
import { TILE_LAYERS } from '../lib/mapTiles';
import { cityLabel, countryName, nearestCity, useCityIndex } from '../lib/places';
import { cn } from '../lib/utils';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

interface PlaceDialogProps {
  /** Éléments à situer (au moins un). */
  targets: MediaItem[];
  /** Éléments où chercher des suggestions (photos prises peu avant ou après). */
  items: MediaItem[];
  mapStyle: MapStyle;
  onSave: (place: ManualPlace) => void;
  /** Proposé si un des éléments a déjà un lieu ajouté à la main. */
  onRemove?: () => void;
  onClose: () => void;
}

/** Dernier lieu choisi pendant la session : la carte s'y ouvre pour la photo suivante. */
let lastPlace: ManualPlace | null = null;
const DEFAULT_VIEW: { center: [number, number]; zoom: number } = { center: [46.6, 2.4], zoom: 5 };

/** Choisir le lieu d'une ou plusieurs photos : sur la carte, par une ville, ou comme une photo voisine. */
export default function PlaceDialog({ targets, items, mapStyle, onSave, onRemove, onClose }: PlaceDialogProps) {
  const first = targets[0];
  const located = targets.find((target) => target.lat !== undefined && target.lon !== undefined);
  const [pin, setPin] = useState<ManualPlace | null>(located ? { lat: located.lat!, lon: located.lon! } : null);
  const [query, setQuery] = useState('');
  const cities = useCityIndex(true);
  const suggestions = useMemo(() => (targets.length === 1 ? suggestPlaces(first, items) : []), [targets.length, first, items]);
  const matches = useMemo(() => (cities ? searchCities(cities, query) : []), [cities, query]);
  const pinCity = cities && pin ? nearestCity(cities, pin.lat, pin.lon) : null;

  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const initialRef = useRef({ pin, suggestion: suggestions[0] ?? null });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const tiles = TILE_LAYERS[mapStyle];
    const map = L.map(container, { zoomControl: false, attributionControl: true });
    L.tileLayer(tiles.url, { attribution: tiles.attribution, maxZoom: tiles.maxZoom }).addTo(map);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    const { pin: initialPin, suggestion } = initialRef.current;
    const start = initialPin ?? suggestion ?? lastPlace;
    if (start) map.setView([start.lat, start.lon], initialPin ? 15 : 12);
    else map.setView(DEFAULT_VIEW.center, DEFAULT_VIEW.zoom);
    map.on('click', (event: L.LeafletMouseEvent) => setPin({ lat: event.latlng.lat, lon: event.latlng.lng }));
    mapRef.current = map;
    // La carte naît pendant l'ouverture animée de la fenêtre : sa taille est recalculée ensuite.
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(container);
    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, [mapStyle]);

  // L'épingle suit le lieu choisi ; on peut aussi la faire glisser.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!pin) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    if (markerRef.current) {
      markerRef.current.setLatLng([pin.lat, pin.lon]);
    } else {
      const marker = L.marker([pin.lat, pin.lon], {
        draggable: true,
        keyboard: false,
        icon: L.divIcon({ className: 'photo-pin', html: '<div class="location-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
      }).addTo(map);
      marker.on('dragend', () => {
        const position = marker.getLatLng();
        setPin({ lat: position.lat, lon: position.lng });
      });
      markerRef.current = marker;
    }
  }, [pin, mapStyle]);

  /** Place l'épingle et centre la carte dessus. */
  const goTo = (place: ManualPlace, zoom: number) => {
    setPin({ lat: place.lat, lon: place.lon });
    mapRef.current?.setView([place.lat, place.lon], zoom);
  };

  const save = () => {
    if (!pin) return;
    lastPlace = pin;
    onSave(pin);
  };

  const title = targets.length === 1 ? `Lieu de ${first.name}` : `Lieu de ${targets.length.toLocaleString('fr-FR')} éléments`;

  return (
    <Dialog
      open
      title={title}
      description="Le lieu est enregistré dans MetaMap ; le fichier n’est pas modifié."
      onClose={onClose}
      className="max-w-3xl"
      footer={
        <>
          {onRemove && (
            <Button variant="danger-soft" className="mr-auto" onClick={onRemove}>
              Retirer le lieu ajouté
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button variant="primary" onClick={save} disabled={!pin}>
            Enregistrer le lieu
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="relative">
          <label className="flex h-10 items-center gap-2 rounded-lg border border-line bg-surface px-3 focus-within:border-accent">
            <Search className="size-4 shrink-0 text-faint" aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && matches[0]) {
                  event.preventDefault();
                  goTo(matches[0], 12);
                  setQuery('');
                }
              }}
              placeholder={cities ? 'Rechercher une ville (sans connexion)' : 'Chargement des villes…'}
              aria-label="Rechercher une ville"
              className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint"
            />
          </label>
          {matches.length > 0 && (
            <ul role="listbox" aria-label="Villes" className="absolute inset-x-0 top-11 z-[1000] overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-xl">
              {matches.map((city) => (
                <li key={city.index}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    onClick={() => {
                      goTo(city, 12);
                      setQuery('');
                    }}
                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-surface-2"
                  >
                    <MapPin className="size-4 shrink-0 text-faint" />
                    <span className="min-w-0 flex-1 truncate">{city.name}</span>
                    <span className="shrink-0 text-sm text-muted">{countryName(city.country)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {suggestions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-sm text-muted">Comme une photo voisine :</span>
            {suggestions.map((suggestion) => {
              const city = cities ? nearestCity(cities, suggestion.lat, suggestion.lon) : null;
              return (
                <button
                  key={suggestion.from.id}
                  type="button"
                  onClick={() => goTo(suggestion, 15)}
                  title={`Lieu de ${suggestion.from.name}`}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors',
                    pin?.lat === suggestion.lat && pin.lon === suggestion.lon
                      ? 'border-accent/40 bg-accent-soft text-accent'
                      : 'border-line bg-surface text-ink hover:border-line-strong hover:bg-surface-2',
                  )}
                >
                  <History className="size-3.5" />
                  {city ? city.name : suggestion.from.name}
                  <span className="text-muted">{formatGap(suggestion.minutes)}</span>
                </button>
              );
            })}
          </div>
        )}

        <div ref={containerRef} className="h-[340px] overflow-hidden rounded-xl border border-line bg-surface-2" />

        <p className="min-h-5 text-sm text-muted" aria-live="polite">
          {pin ? (
            <>
              <span className="font-medium text-ink">{pinCity ? cityLabel(pinCity) : 'Loin de toute ville'}</span>
              <span className="tabular-nums">, {formatCoordinates(pin.lat, pin.lon)}</span>
            </>
          ) : (
            'Cliquez sur la carte pour placer le lieu, ou cherchez une ville.'
          )}
        </p>
      </div>
    </Dialog>
  );
}
