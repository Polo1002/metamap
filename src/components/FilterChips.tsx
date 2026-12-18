import { Camera, Check, ChevronDown, Film, Image, MapPin, MapPinOff, Star, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { FilterCounts, QuickFilters } from '../lib/filters';
import { NO_FILTERS, hasFilters } from '../lib/filters';
import { cn } from '../lib/utils';
import { Menu, MenuLabel } from './ui/Menu';

const chipClass = (active: boolean) =>
  cn(
    'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm whitespace-nowrap transition-colors [&_svg]:size-3.5 [&_svg]:shrink-0',
    active ? 'border-accent/40 bg-accent-soft text-accent' : 'border-line bg-surface text-ink hover:border-line-strong hover:bg-surface-2',
  );

function Chip({ active, icon, label, count, onClick }: { active: boolean; icon: ReactNode; label: string; count: number; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick} className={chipClass(active)}>
      {icon}
      {label}
      <span className={cn('tabular-nums', active ? 'text-accent/75' : 'text-faint')}>{count.toLocaleString('fr-FR')}</span>
    </button>
  );
}

interface FilterChipsProps {
  filters: QuickFilters;
  counts: FilterCounts;
  onChange: (filters: QuickFilters) => void;
  /** Pastilles inutiles dans la vue en cours (la vue Vidéos n'a pas besoin du filtre Vidéos). */
  hideKind?: boolean;
  hideFavorites?: boolean;
}

/** Filtres rapides : type, favoris, lieu, appareil. Un second clic sur une pastille la désactive. */
export function FilterChips({ filters, counts, onChange, hideKind, hideFavorites }: FilterChipsProps) {
  const set = (patch: Partial<QuickFilters>) => onChange({ ...filters, ...patch });
  const toggle = <K extends keyof QuickFilters>(key: K, value: QuickFilters[K]) => set({ [key]: filters[key] === value ? NO_FILTERS[key] : value });
  const showKind = !hideKind && counts.images > 0 && counts.videos > 0;
  const showLocation = counts.located > 0 && counts.unlocated > 0;
  const showCameras = counts.cameras.length > 1;

  return (
    <div role="group" aria-label="Filtres" className="flex flex-wrap items-center gap-1.5">
      {showKind && (
        <>
          <Chip active={filters.kind === 'image'} icon={<Image />} label="Photos" count={counts.images} onClick={() => toggle('kind', 'image')} />
          <Chip active={filters.kind === 'video'} icon={<Film />} label="Vidéos" count={counts.videos} onClick={() => toggle('kind', 'video')} />
        </>
      )}
      {!hideFavorites && counts.favorites > 0 && (
        <Chip active={filters.favorites} icon={<Star />} label="Favoris" count={counts.favorites} onClick={() => set({ favorites: !filters.favorites })} />
      )}
      {showLocation && (
        <>
          <Chip active={filters.location === 'with'} icon={<MapPin />} label="Avec lieu" count={counts.located} onClick={() => toggle('location', 'with')} />
          <Chip active={filters.location === 'without'} icon={<MapPinOff />} label="Sans lieu" count={counts.unlocated} onClick={() => toggle('location', 'without')} />
        </>
      )}
      {showCameras && (
        <Menu
          align="start"
          className="scrollbar-thin max-h-80 overflow-y-auto"
          trigger={({ open, toggle: toggleMenu }) => (
            <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={toggleMenu} className={chipClass(filters.camera !== null)}>
              <Camera />
              <span className="max-w-48 truncate">{filters.camera ?? 'Appareil'}</span>
              <ChevronDown />
            </button>
          )}
        >
          {(close) => (
            <>
              <MenuLabel>Appareil</MenuLabel>
              {counts.cameras.map((camera) => {
                const active = filters.camera === camera.name;
                return (
                  <button
                    key={camera.name}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => {
                      close();
                      toggle('camera', camera.name);
                    }}
                    className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-[15px] hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none"
                  >
                    <Check className={cn('size-4 shrink-0 text-accent', !active && 'invisible')} />
                    <span className="min-w-0 flex-1 truncate">{camera.name}</span>
                    <span className="text-sm text-faint tabular-nums">{camera.count.toLocaleString('fr-FR')}</span>
                  </button>
                );
              })}
            </>
          )}
        </Menu>
      )}
      {hasFilters(filters) && (
        <button
          type="button"
          onClick={() => onChange(NO_FILTERS)}
          className="inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-ink [&_svg]:size-3.5"
        >
          <X />
          Effacer les filtres
        </button>
      )}
    </div>
  );
}
