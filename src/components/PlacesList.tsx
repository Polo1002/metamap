import { ChevronRight, Loader2, MapPinOff, Search, X } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useThumbnailUrl } from '../hooks/useThumbnailUrl';
import { formatCount, normalizeText } from '../lib/format';
import type { PlaceCity, PlaceCountry } from '../lib/places';
import { cn } from '../lib/utils';
import { IconButton } from './ui/Button';

/** Au-delà, un champ permet de filtrer la liste. */
const FILTER_FROM = 10;

const CityThumb = memo(function CityThumb({ city, rank }: { city: PlaceCity; rank: number }) {
  // Après les épingles de la carte : les miniatures de la liste passent en dernier, dans l'ordre.
  const url = useThumbnailUrl(city.items[0], 100 + rank);
  return (
    <span className="size-9 shrink-0 overflow-hidden rounded-md bg-tile">
      {url && <img src={url} alt="" draggable={false} className="size-full object-cover" />}
    </span>
  );
});

/** Pays et villes dont le nom contient tous les mots cherchés (sans tenir compte des accents). */
function filterCountries(countries: PlaceCountry[], query: string): PlaceCountry[] {
  const words = normalizeText(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return countries;
  const matches = (text: string) => words.every((word) => normalizeText(text).includes(word));
  return countries
    .map((country) =>
      matches(country.name) ? country : { ...country, cities: country.cities.filter((city) => matches(`${city.name} ${country.name}`)) },
    )
    .filter((country) => country.cities.length > 0);
}

interface PlacesListProps {
  /** null : liste en préparation (chargement des villes). */
  countries: PlaceCountry[] | null;
  activeKey: string | null;
  onSelect: (city: PlaceCity, country: PlaceCountry) => void;
  onClose: () => void;
}

/** Lieux des photos par pays puis par ville, nommés hors ligne (GeoNames). */
export function PlacesList({ countries, activeKey, onSelect, onClose }: PlacesListProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [query, setQuery] = useState('');

  const cityCount = countries?.reduce((sum, country) => sum + country.cities.length, 0) ?? 0;
  const countryCount = countries?.filter((country) => country.code).length ?? 0;

  const shown = useMemo(() => filterCountries(countries ?? [], query), [countries, query]);

  const toggle = (code: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });

  let rank = 0;
  return (
    <aside
      aria-label="Liste des lieux"
      className="absolute inset-y-0 left-0 z-[500] flex w-full max-w-[320px] animate-slide-in-left flex-col border-r border-line bg-paper shadow-2xl md:relative md:animate-none md:shadow-none"
    >
      <div className="flex shrink-0 items-start gap-3 px-5 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-xl font-semibold tracking-tight">Lieux</h2>
          <p className="text-sm text-muted tabular-nums">
            {countries ? `${formatCount(cityCount, 'ville')} dans ${formatCount(countryCount, 'pays', 'pays')}` : 'Préparation de la liste…'}
          </p>
        </div>
        <IconButton label="Fermer la liste" onClick={onClose}>
          <X />
        </IconButton>
      </div>

      {cityCount > FILTER_FROM && (
        <label className="mx-5 mb-2 flex h-9 shrink-0 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 focus-within:border-accent">
          <Search className="size-4 shrink-0 text-faint" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filtrer les villes ou les pays"
            aria-label="Filtrer les lieux"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
          />
        </label>
      )}

      <nav aria-label="Lieux par pays" className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {!countries && (
          <div className="flex items-center gap-2 px-2 py-3 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" /> Lecture des noms de villes
          </div>
        )}
        {countries && shown.length === 0 && <p className="px-2 py-3 text-sm text-muted">Aucun lieu ne correspond à « {query} ».</p>}
        {shown.map((country) => {
          const id = country.code || 'ailleurs';
          const open = query.trim() !== '' || !collapsed.has(id);
          return (
            <section key={id} className="mt-1 first:mt-0">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => toggle(id)}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-2"
              >
                {country.code ? (
                  <ChevronRight className={cn('size-4 shrink-0 text-faint transition-transform', open && 'rotate-90')} />
                ) : (
                  <MapPinOff className="size-4 shrink-0 text-faint" />
                )}
                <span className="min-w-0 flex-1 truncate font-medium">{country.name}</span>
                <span className="text-sm text-muted tabular-nums">{country.count.toLocaleString('fr-FR')}</span>
              </button>
              {open && (
                <ul>
                  {country.cities.map((city) => {
                    const active = city.key === activeKey;
                    return (
                      <li key={city.key}>
                        <button
                          type="button"
                          aria-current={active ? 'true' : undefined}
                          onClick={() => onSelect(city, country)}
                          className={cn(
                            'flex w-full items-center gap-3 rounded-lg py-1.5 pr-2 pl-3 text-left text-sm transition-colors',
                            active ? 'bg-accent-soft text-accent' : 'hover:bg-surface-2',
                          )}
                        >
                          <CityThumb city={city} rank={rank++} />
                          <span className={cn('min-w-0 flex-1 truncate', active && 'font-medium')}>{city.name}</span>
                          <span className={cn('tabular-nums', active ? 'text-accent' : 'text-muted')}>{city.items.length.toLocaleString('fr-FR')}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </nav>

      <p className="shrink-0 border-t border-line px-5 py-2.5 text-xs text-faint">Noms des villes : GeoNames (CC BY 4.0), trouvés sans connexion.</p>
    </aside>
  );
}
