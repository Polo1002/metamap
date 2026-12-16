import { ChevronDown, ChevronUp, Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { MapStyle, NavItemConfig, NavSection, Settings, ThemeMode } from '../types';
import { formatBytes, formatCount } from '../lib/format';
import { clearThumbnailCache, isDesktopApp, thumbnailCacheSize } from '../platform/desktop';
import { TILE_LAYERS } from '../lib/mapTiles';
import { DEFAULT_SETTINGS, LOCKED_VIEWS, NAV_LABELS, NAV_SECTION_LABELS } from '../lib/settings';
import { cn } from '../lib/utils';
import { NAV_ICONS } from './Sidebar';
import { Button, IconButton } from './ui/Button';
import { Switch } from './ui/Switch';

interface SettingsViewProps {
  settings: Settings;
  onChange: (settings: Settings) => void;
  hiddenCount: number;
  onUnhideAll: () => void;
  libraryCount: number;
  onClearLibrary: () => void;
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="grid gap-4 border-t border-line py-8 first:border-t-0 first:pt-2 md:grid-cols-[220px_minmax(0,1fr)] md:gap-10">
      <div>
        <h2 className="font-display text-lg font-semibold tracking-tight">{title}</h2>
        {description && <p className="mt-1 text-sm leading-relaxed text-muted">{description}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-1">{children}</div>
    </section>
  );
}

function SettingRow({ label, hint, control }: { label: string; hint?: string; control: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 py-2.5">
      <div className="min-w-0">
        <p className="text-ink">{label}</p>
        {hint && <p className="text-sm leading-snug text-muted">{hint}</p>}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

const THEMES: Array<{ value: ThemeMode; label: string; icon: ReactNode }> = [
  { value: 'auto', label: 'Système', icon: <Monitor className="size-4" /> },
  { value: 'light', label: 'Clair', icon: <Sun className="size-4" /> },
  { value: 'dark', label: 'Sombre', icon: <Moon className="size-4" /> },
];

const selectClass = 'h-9 rounded-lg border border-line bg-surface px-3 text-[15px] text-ink focus:border-accent focus:outline-none';

/** Application Mac : place occupée par les vignettes gardées sur le disque. */
function ThumbnailCacheRow() {
  const [size, setSize] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    thumbnailCacheSize()
      .then((bytes) => {
        if (!cancelled) setSize(bytes);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const clear = async () => {
    setBusy(true);
    try {
      await clearThumbnailCache();
      setSize(0);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingRow
      label="Vignettes enregistrées"
      hint={`${size === null ? 'Calcul…' : formatBytes(size)} sur ce Mac. Elles rendent l’affichage immédiat ; MetaMap les refait au besoin.`}
      control={
        <Button size="sm" disabled={busy || !size} onClick={() => void clear()}>
          Effacer
        </Button>
      }
    />
  );
}

export default function SettingsView({ settings, onChange, hiddenCount, onUnhideAll, libraryCount, onClearLibrary }: SettingsViewProps) {
  const set = (patch: Partial<Settings>) => onChange({ ...settings, ...patch });
  const setBadge = (key: keyof Settings['badges'], value: boolean) => set({ badges: { ...settings.badges, [key]: value } });

  const updateNav = (index: number, patch: Partial<NavItemConfig>) => set({ nav: settings.nav.map((item, i) => (i === index ? { ...item, ...patch } : item)) });
  const moveNav = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= settings.nav.length) return;
    const nav = [...settings.nav];
    [nav[index], nav[target]] = [nav[target], nav[index]];
    set({ nav });
  };

  return (
    <div className="mx-auto max-w-4xl px-4 pt-2 pb-20 sm:px-6">
      <Section title="Apparence">
        <div className="flex items-center justify-between gap-6 py-2.5">
          <p>Thème</p>
          <div role="radiogroup" aria-label="Thème" className="inline-flex rounded-lg border border-line bg-surface-2 p-0.5">
            {THEMES.map((theme) => (
              <button
                key={theme.value}
                type="button"
                role="radio"
                aria-checked={settings.theme === theme.value}
                onClick={() => set({ theme: theme.value })}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm transition-colors',
                  settings.theme === theme.value ? 'bg-surface font-medium text-ink shadow-sm' : 'text-muted hover:text-ink',
                )}
              >
                {theme.icon}
                {theme.label}
              </button>
            ))}
          </div>
        </div>
      </Section>

      <Section title="Vignettes" description="Pictogrammes affichés sur les photos pour repérer d’un coup d’œil les fichiers incomplets.">
        <SettingRow
          label="Résolution"
          hint="« 8K » pour les très grandes images, « 4K » barré sous 3 500 px."
          control={<Switch label="Afficher la résolution" checked={settings.badges.quality} onChange={(value) => setBadge('quality', value)} />}
        />
        <SettingRow
          label="Lieu manquant"
          hint="Quand le fichier n’a pas de coordonnées GPS."
          control={<Switch label="Signaler les lieux manquants" checked={settings.badges.location} onChange={(value) => setBadge('location', value)} />}
        />
        <SettingRow
          label="Peu de métadonnées"
          hint="« M » barré sous 10 champs, souvent le signe d’une image retouchée ou exportée."
          control={<Switch label="Signaler les métadonnées pauvres" checked={settings.badges.metadata} onChange={(value) => setBadge('metadata', value)} />}
        />
      </Section>

      <Section title="Carte" description="Les fonds de carte et les noms de lieux viennent d’OpenStreetMap ; vos photos, elles, ne quittent pas l’ordinateur.">
        <SettingRow
          label="Fond de carte"
          control={
            <select value={settings.mapStyle} onChange={(event) => set({ mapStyle: event.target.value as MapStyle })} aria-label="Fond de carte" className={selectClass}>
              {(Object.keys(TILE_LAYERS) as MapStyle[]).map((style) => (
                <option key={style} value={style}>
                  {TILE_LAYERS[style].label}
                </option>
              ))}
            </select>
          }
        />
        <SettingRow
          label="Nommer les lieux"
          hint="Envoie les coordonnées d’un lieu (arrondies à 100 m environ) au service Nominatim quand vous l’ouvrez."
          control={<Switch label="Nommer les lieux" checked={settings.placeNames} onChange={(placeNames) => set({ placeNames })} />}
        />
      </Section>

      <Section title="Navigation" description="Ordre, visibilité et rubrique des entrées de la barre latérale.">
        <ul className="flex flex-col gap-1">
          {settings.nav.map((item, index) => {
            const Icon = NAV_ICONS[item.id];
            const locked = LOCKED_VIEWS.has(item.id);
            return (
              <li key={item.id} className="flex items-center gap-2 rounded-lg py-1.5 pr-1 pl-2 hover:bg-surface-2">
                <div className="flex flex-col">
                  <IconButton label={`Monter ${NAV_LABELS[item.id]}`} className="size-5 [&_svg]:size-4" disabled={index === 0} onClick={() => moveNav(index, -1)}>
                    <ChevronUp />
                  </IconButton>
                  <IconButton label={`Descendre ${NAV_LABELS[item.id]}`} className="size-5 [&_svg]:size-4" disabled={index === settings.nav.length - 1} onClick={() => moveNav(index, 1)}>
                    <ChevronDown />
                  </IconButton>
                </div>
                <Icon className="size-[18px] shrink-0 text-faint" />
                <span className={cn('min-w-0 flex-1 truncate', !item.visible && 'text-faint')}>{NAV_LABELS[item.id]}</span>
                <select
                  value={item.section}
                  onChange={(event) => updateNav(index, { section: event.target.value as NavSection })}
                  aria-label={`Rubrique de ${NAV_LABELS[item.id]}`}
                  className={cn(selectClass, 'h-8 text-sm')}
                >
                  {(Object.keys(NAV_SECTION_LABELS) as NavSection[]).map((section) => (
                    <option key={section} value={section}>
                      {NAV_SECTION_LABELS[section]}
                    </option>
                  ))}
                </select>
                <Switch
                  label={item.visible ? `Masquer ${NAV_LABELS[item.id]}` : `Afficher ${NAV_LABELS[item.id]}`}
                  checked={item.visible}
                  disabled={locked}
                  onChange={(visible) => updateNav(index, { visible })}
                />
              </li>
            );
          })}
        </ul>
        <div className="mt-2">
          <Button size="sm" variant="ghost" onClick={() => set({ nav: DEFAULT_SETTINGS.nav })}>
            Rétablir l’ordre par défaut
          </Button>
        </div>
      </Section>

      <Section
        title="Données"
        description={
          isDesktopApp
            ? 'Favoris, albums, corbeille et réglages sont enregistrés sur ce Mac.'
            : 'Favoris, albums, corbeille et réglages sont enregistrés dans ce navigateur, sur cet ordinateur.'
        }
      >
        {(!isDesktopApp || hiddenCount > 0) && (
          <SettingRow
            label="Éléments supprimés de la corbeille"
            hint={hiddenCount > 0 ? `${formatCount(hiddenCount, 'élément masqué', 'éléments masqués')} définitivement.` : 'Aucun élément masqué.'}
            control={
              <Button size="sm" disabled={hiddenCount === 0} onClick={onUnhideAll}>
                Tout réafficher
              </Button>
            }
          />
        )}
        {isDesktopApp && <ThumbnailCacheRow />}
        <SettingRow
          label="Bibliothèque"
          hint={
            isDesktopApp
              ? 'Retire tous les dossiers de MetaMap : ils ne seront plus rouverts au lancement. Vos fichiers ne sont pas touchés.'
              : 'Décharge tous les dossiers. Vos fichiers, favoris et albums sont conservés.'
          }
          control={
            <Button size="sm" variant="danger-soft" disabled={libraryCount === 0} onClick={onClearLibrary}>
              {isDesktopApp ? 'Tout retirer' : 'Tout décharger'}
            </Button>
          }
        />
      </Section>
    </div>
  );
}
