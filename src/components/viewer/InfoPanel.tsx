import { Calendar, Camera, ExternalLink, File as FileIcon, FileSearch, Loader2, MapPin, MapPinOff, MapPinPlus, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import type { MapStyle, MediaItem } from '../../types';
import { formatBytes, formatCoordinates, formatDuration, formatLongDate, formatNumber, formatWeekdayTime } from '../../lib/format';
import { getCachedPlaceName, reversePlaceName } from '../../lib/geocode';
import { cityLabel, nearestCity, useCityIndex } from '../../lib/places';
import { FEW_METADATA_THRESHOLD, hasLocation, megapixels } from '../../lib/library';
import { TILE_LAYERS, openStreetMapUrl } from '../../lib/mapTiles';
import { readAllMetadata, type MetadataGroup } from '../../lib/metadata';
import { cameraLabel, lensLabel } from '../../lib/metadataParsers';
import { isDesktopApp } from '../../platform/desktop';
import { Button, IconButton } from '../ui/Button';
import { PhotoContent } from './PhotoContent';
import { Row } from './Row';

const LocationMap = lazy(() => import('./LocationMap'));

function usePlaceName(item: MediaItem, enabled: boolean, language: string) {
  const lat = item.lat;
  const lon = item.lon;
  const cached = lat !== undefined && lon !== undefined ? getCachedPlaceName(lat, lon, language) : undefined;
  const [fetched, setFetched] = useState<{ key: string; name: string | null } | null>(null);
  const key = `${lat},${lon}`;

  useEffect(() => {
    if (!enabled || cached || lat === undefined || lon === undefined) return;
    let cancelled = false;
    reversePlaceName(lat, lon, language).then((name) => {
      if (!cancelled) setFetched({ key, name });
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, cached, lat, lon, language, key]);

  if (cached) return { name: cached, loading: false };
  if (!enabled) return { name: null, loading: false };
  if (fetched?.key === key) return { name: fetched.name, loading: false };
  return { name: null, loading: true };
}

function AllMetadata({ item }: { item: MediaItem }) {
  const [state, setState] = useState<{ status: 'idle' } | { status: 'loading' } | { status: 'error' } | { status: 'ready'; groups: MetadataGroup[] }>({
    status: 'idle',
  });

  const load = async () => {
    setState({ status: 'loading' });
    try {
      setState({ status: 'ready', groups: await readAllMetadata(item) });
    } catch (error) {
      console.warn(error);
      setState({ status: 'error' });
    }
  };

  if (state.status === 'idle' || state.status === 'loading') {
    return (
      <button
        type="button"
        onClick={load}
        disabled={state.status === 'loading'}
        className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-ink hover:bg-surface-2 disabled:opacity-60"
      >
        {state.status === 'loading' ? <Loader2 className="size-4 animate-spin" /> : <FileSearch className="size-4" />}
        Afficher toutes les métadonnées
      </button>
    );
  }

  if (state.status === 'error') return <p className="text-sm text-danger">Les métadonnées de ce fichier n’ont pas pu être lues.</p>;
  if (state.groups.length === 0) return <p className="text-sm text-muted">Ce fichier ne contient pas de métadonnées détaillées.</p>;

  return (
    <div className="flex flex-col gap-4">
      {state.groups.map((group) => (
        <div key={group.title}>
          <h4 className="mb-1.5 text-sm font-semibold text-ink">{group.title}</h4>
          <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1 text-[13px] leading-snug">
            {group.entries.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="truncate text-muted" title={key}>
                  {key}
                </dt>
                <dd className="break-words text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

interface InfoPanelProps {
  item: MediaItem;
  mapStyle: MapStyle;
  placeNames: boolean;
  onClose: () => void;
  /** Choisir ou corriger le lieu (absent dans la corbeille). */
  onEditPlace?: (item: MediaItem) => void;
  /** Chercher les photos qui montrent la même chose. */
  onSearch: (query: string) => void;
}

export default function InfoPanel({ item, mapStyle, placeNames, onClose, onEditPlace, onSearch }: InfoPanelProps) {
  const located = hasLocation(item);
  const place = usePlaceName(item, located && placeNames, TILE_LAYERS[mapStyle].language);
  // Ville trouvée sur place, sans connexion : affichée tout de suite, ou à la place du nom en ligne s'il est désactivé.
  const cities = useCityIndex(located);
  const nearest = cities && located ? nearestCity(cities, item.lat!, item.lon!) : null;
  const camera = cameraLabel(item.make, item.model);
  const lens = lensLabel(item.lens, item.model);
  const mpx = megapixels(item);

  return (
    <aside aria-label="Informations" className="flex h-full w-[360px] max-w-full flex-col border-l border-line bg-surface text-ink">
      <div className="flex h-16 shrink-0 items-center justify-between pr-3 pl-5">
        <h2 className="font-display text-xl font-semibold tracking-tight">Informations</h2>
        <IconButton label="Fermer les informations (I)" onClick={onClose}>
          <X />
        </IconButton>
      </div>

      <div className="scrollbar-thin flex-1 overflow-y-auto px-5 pb-8">
        {item.description && <p className="mb-6 leading-relaxed">{item.description}</p>}

        <div className="flex flex-col gap-5">
          <Row icon={<Calendar />}>
            <p>{formatLongDate(item.date)}</p>
            <p className="text-sm text-muted">{formatWeekdayTime(item.date)}</p>
            {!item.hasCaptureDate && <p className="mt-1 text-[13px] text-faint">Date de modification du fichier : la date de prise de vue est inconnue.</p>}
          </Row>

          <Row icon={<Camera />}>
            <p>{camera ?? 'Appareil inconnu'}</p>
            {lens && <p className="text-sm text-muted">{lens}</p>}
            {item.settings.length > 0 && (
              <ul aria-label="Réglages de prise de vue" className="mt-2 flex flex-wrap gap-1.5 text-[13px] text-ink tabular-nums">
                {item.settings.map((setting) => (
                  <li key={setting} className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5">
                    {setting}
                  </li>
                ))}
              </ul>
            )}
            {item.kind === 'video' && item.duration ? <p className="text-sm text-muted">Durée {formatDuration(item.duration)}</p> : null}
          </Row>

          <Row icon={<FileIcon />}>
            <p className="break-all">{item.name}</p>
            <p className="text-sm text-muted tabular-nums">
              {item.width > 0 ? `${item.width} × ${item.height} px` : 'Dimensions inconnues'}
              {item.kind === 'image' && mpx > 0 && `, ${formatNumber(mpx)} Mpx`}
            </p>
            <p className="text-sm text-muted">
              {formatBytes(item.size)}, {item.ext.toUpperCase() || 'format inconnu'}
            </p>
            <p className="mt-1 text-[13px] break-all text-faint">{item.dir || item.root}</p>
          </Row>

          {isDesktopApp && <PhotoContent item={item} onSearch={onSearch} />}

          <Row icon={located ? <MapPin className="text-pin" /> : <MapPinOff />}>
            {located ? (
              <>
                <p>{place.name ?? (nearest ? cityLabel(nearest) : place.loading ? 'Recherche du lieu…' : 'Lieu')}</p>
                <p className="text-sm text-muted tabular-nums">{formatCoordinates(item.lat!, item.lon!)}</p>
                {item.manualPlace && <p className="mt-1 text-[13px] text-faint">Lieu ajouté dans MetaMap : le fichier n’indique pas celui-ci.</p>}
                <div className="mt-3 h-44 overflow-hidden rounded-xl border border-line bg-surface-2">
                  <Suspense fallback={null}>
                    <LocationMap lat={item.lat!} lon={item.lon!} mapStyle={mapStyle} />
                  </Suspense>
                </div>
                <a
                  href={openStreetMapUrl(item.lat!, item.lon!)}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline"
                >
                  Ouvrir dans OpenStreetMap
                  <ExternalLink className="size-3.5" />
                </a>
                {onEditPlace && (
                  <Button variant="ghost" size="sm" icon={<MapPinPlus className="size-4" />} className="mt-2 -ml-3 flex" onClick={() => onEditPlace(item)}>
                    {item.manualPlace ? 'Modifier ou retirer le lieu…' : 'Corriger le lieu…'}
                  </Button>
                )}
              </>
            ) : (
              <>
                <p>Pas de coordonnées GPS</p>
                <p className="text-sm text-muted">Ce fichier n’indique pas où il a été pris.</p>
                {onEditPlace && (
                  <Button size="sm" icon={<MapPinPlus className="size-4" />} className="mt-3" onClick={() => onEditPlace(item)}>
                    Ajouter un lieu…
                  </Button>
                )}
              </>
            )}
          </Row>
        </div>

        <div className="mt-7 border-t border-line pt-5">
          <h3 className="font-semibold">Métadonnées</h3>
          <p className="mt-0.5 mb-3 text-sm text-muted">
            {item.metadataCount} champ{item.metadataCount > 1 ? 's' : ''} lu{item.metadataCount > 1 ? 's' : ''} à l’import
            {item.metadataCount < FEW_METADATA_THRESHOLD && ' : c’est peu, le fichier a sans doute été retouché ou exporté.'}
          </p>
          <AllMetadata key={item.id} item={item} />
        </div>
      </div>
    </aside>
  );
}
