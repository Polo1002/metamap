import { MapPinOff, Monitor, Moon, RotateCcw, Sun } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { MapStyle, PlaceLayout, Settings, ThemeMode } from '../types';
import { formatBytes, formatCount } from '../lib/format';
import { HELP_LINKS } from '../lib/helpLinks';
import { usePreparationStatus } from '../hooks/useThumbnailPreparation';
import { clearStore, storeAvailable, storeSummary } from '../lib/thumbnailStore';
import { clearThumbnailCache, isDesktopApp, openInBrowser, thumbnailCacheSize } from '../platform/desktop';
import { TILE_LAYERS } from '../lib/mapTiles';
import { sameNav } from '../lib/navOrder';
import { DEFAULT_SETTINGS } from '../lib/settings';
import { Badge } from './Gallery';
import { Button } from './ui/Button';
import { Segmented } from './ui/Segmented';
import { Switch } from './ui/Switch';
import { AnalysisSettings, type AnalysisSettingsProps } from './settings/AnalysisSettings';
import { BackupSettings } from './settings/BackupSettings';
import { NavOrder } from './settings/NavOrder';
import { Section, SettingRow } from './settings/parts';

interface SettingsViewProps {
  settings: Settings;
  onChange: (settings: Settings) => void;
  hiddenCount: number;
  onUnhideAll: () => void;
  libraryCount: number;
  onClearLibrary: () => void;
  analysis: Pick<AnalysisSettingsProps, 'libraryItems' | 'unanalysed' | 'onAnalysedChange' | 'onDetails'>;
}

const THEMES: Array<{ value: ThemeMode; label: string; icon: ReactNode }> = [
  { value: 'auto', label: 'Système', icon: <Monitor className="size-4" /> },
  { value: 'light', label: 'Clair', icon: <Sun className="size-4" /> },
  { value: 'dark', label: 'Sombre', icon: <Moon className="size-4" /> },
];

const MAP_STYLES = (Object.keys(TILE_LAYERS) as MapStyle[]).map((value) => ({ value, label: TILE_LAYERS[value].label }));

const PLACE_LAYOUTS: Array<{ value: PlaceLayout; label: string }> = [
  { value: 'side', label: 'À côté de la carte' },
  { value: 'full', label: 'En grand' },
];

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

/** Version web : vignettes gardées dans ce navigateur d'une visite à l'autre. */
function StoredThumbnailsRow() {
  const [summary, setSummary] = useState<{ count: number; bytes: number | null } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    storeSummary()
      .then((result) => {
        if (!cancelled) setSummary(result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const clear = async () => {
    setBusy(true);
    try {
      await clearStore();
      setSummary({ count: 0, bytes: null });
    } finally {
      setBusy(false);
    }
  };

  const detail =
    summary === null
      ? 'Calcul…'
      : summary.count === 0
        ? 'Aucune pour l’instant.'
        : `${formatCount(summary.count, 'vignette gardée', 'vignettes gardées')}${summary.bytes ? `, ${formatBytes(summary.bytes)}` : ''}.`;
  return (
    <SettingRow
      label="Vignettes gardées dans ce navigateur"
      hint={`${detail} Elles s’affichent tout de suite à la visite suivante ; MetaMap prépare les autres quand la page est calme.`}
      control={
        <Button size="sm" disabled={busy || !summary?.count} onClick={() => void clear()}>
          Effacer
        </Button>
      }
    />
  );
}

/** Application Mac : avancement de la préparation des vignettes à l'avance. */
function PreparationRow() {
  const status = usePreparationStatus();
  let hint = 'Sur secteur, MetaMap prépare les vignettes de toute la bibliothèque en arrière-plan, pour un défilement immédiat.';
  if (status && status.total > 0) {
    const ready = `${status.done.toLocaleString('fr-FR')} sur ${formatCount(status.total, 'vignette prête', 'vignettes prêtes')}.`;
    if (status.paused === 'batterie') hint = `${ready} En pause tant que le Mac est sur batterie.`;
    else if (status.paused === "économie d'énergie") hint = `${ready} En pause en mode économie d’énergie.`;
    else if (status.paused === 'cache plein') hint = `${ready} La place prévue pour les vignettes est remplie : les suivantes seront faites à l’affichage.`;
    else if (status.done >= status.total) hint = 'Toutes les vignettes de la bibliothèque sont prêtes.';
    else hint = `${ready} La préparation continue en arrière-plan, sans ralentir l’affichage.`;
  }
  return <SettingRow label="Préparation à l’avance" hint={hint} control={null} />;
}

export default function SettingsView({ settings, onChange, hiddenCount, onUnhideAll, libraryCount, onClearLibrary, analysis }: SettingsViewProps) {
  const set = (patch: Partial<Settings>) => onChange({ ...settings, ...patch });
  const setBadge = (key: keyof Settings['badges'], value: boolean) => set({ badges: { ...settings.badges, [key]: value } });

  return (
    <div className="mx-auto max-w-4xl px-4 pt-2 pb-20 sm:px-6">
      <Section title="Apparence">
        <SettingRow label="Thème" control={<Segmented label="Thème" value={settings.theme} options={THEMES} onChange={(theme) => set({ theme })} />} />
      </Section>

      <Section title="Vignettes" description="Pictogrammes affichés sur les photos pour repérer d’un coup d’œil les fichiers incomplets.">
        <SettingRow
          label="Toujours visibles"
          hint="Sinon, les pictogrammes n’apparaissent qu’au survol d’une vignette."
          control={<Switch label="Toujours afficher les pictogrammes" checked={settings.badges.always} onChange={(value) => setBadge('always', value)} />}
        />
        <SettingRow
          label="Résolution"
          example={
            <>
              <Badge title="Résolution 8K">8K</Badge>
              <Badge title="Résolution inférieure à la 4K" struck>
                4K
              </Badge>
            </>
          }
          hint="« 8K » pour les très grandes images, « 4K » barré sous 3 500 px."
          control={<Switch label="Afficher la résolution" checked={settings.badges.quality} onChange={(value) => setBadge('quality', value)} />}
        />
        <SettingRow
          label="Lieu manquant"
          example={
            <Badge title="Pas de coordonnées GPS">
              <MapPinOff />
            </Badge>
          }
          hint="Quand le fichier n’a pas de coordonnées GPS."
          control={<Switch label="Signaler les lieux manquants" checked={settings.badges.location} onChange={(value) => setBadge('location', value)} />}
        />
        <SettingRow
          label="Peu de métadonnées"
          example={
            <Badge title="Peu de métadonnées" struck>
              M
            </Badge>
          }
          hint="« M » barré sous 10 champs, souvent le signe d’une image retouchée ou exportée."
          control={<Switch label="Signaler les métadonnées pauvres" checked={settings.badges.metadata} onChange={(value) => setBadge('metadata', value)} />}
        />
      </Section>

      <Section title="Carte" description="Les fonds de carte et les noms de lieux viennent d’OpenStreetMap ; vos photos, elles, ne quittent pas l’ordinateur.">
        <SettingRow
          label="Fond de carte"
          hint="OpenStreetMap, avec les noms en français ou dans la langue du pays."
          control={<Segmented label="Fond de carte" value={settings.mapStyle} options={MAP_STYLES} onChange={(mapStyle) => set({ mapStyle })} />}
        />
        <SettingRow
          label="Photos d’un lieu"
          hint="Quand vous cliquez sur une épingle de la carte ou sur une ville de la liste."
          control={<Segmented label="Photos d’un lieu" value={settings.placeLayout} options={PLACE_LAYOUTS} onChange={(placeLayout) => set({ placeLayout })} />}
        />
        <SettingRow
          label="Nommer les lieux"
          hint="Envoie les coordonnées d’un lieu (arrondies à 100 m environ) au service Nominatim quand vous l’ouvrez."
          control={<Switch label="Nommer les lieux" checked={settings.placeNames} onChange={(placeNames) => set({ placeNames })} />}
        />
      </Section>

      <Section title="Barre latérale" description="Glissez un onglet pour le changer de place ou de rubrique ; éteignez-le pour le masquer.">
        <NavOrder nav={settings.nav} onChange={(nav) => set({ nav })} />
        <div className="py-2">
          <Button
            size="sm"
            variant="ghost"
            className="-ml-2 px-2 text-muted"
            icon={<RotateCcw className="size-4" />}
            disabled={sameNav(settings.nav, DEFAULT_SETTINGS.nav)}
            onClick={() => set({ nav: DEFAULT_SETTINGS.nav })}
          >
            Rétablir l’ordre par défaut
          </Button>
        </div>
      </Section>

      {isDesktopApp && (
        <Section
          title="Analyse des photos"
          description="Ce que montrent vos photos et le texte qu’on y lit, pour les retrouver dans la recherche et la page Explorer. Tout se passe sur ce Mac : rien n’est envoyé, et vos fichiers sont seulement lus."
        >
          <AnalysisSettings enabled={settings.analysis} onChange={(enabled) => set({ analysis: enabled })} options={settings.analysisOptions} onOptionsChange={(analysisOptions) => set({ analysisOptions })} {...analysis} />
        </Section>
      )}

      <Section
        title="Données"
        description={
          isDesktopApp
            ? 'Favoris, albums, corbeille, dossiers et réglages sont enregistrés dans un fichier sur ce Mac, à chaque changement.'
            : 'Favoris, albums, corbeille et réglages sont enregistrés dans ce navigateur, sur cet ordinateur.'
        }
      >
        <BackupSettings />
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
        {isDesktopApp && <PreparationRow />}
        {!isDesktopApp && storeAvailable() && <StoredThumbnailsRow />}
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

      <Section title="Aide et nouvelles" description="Ce que vous écrivez sur GitHub ou Discord est public : n’y joignez pas de photo personnelle.">
        {HELP_LINKS.map((link) => (
          <SettingRow
            key={link.url}
            label={link.label}
            hint={link.hint}
            control={
              <Button size="sm" onClick={() => openLink(link.url)}>
                Ouvrir
              </Button>
            }
          />
        ))}
      </Section>
    </div>
  );
}

/** Application Mac : navigateur par défaut ; version web : nouvel onglet. */
function openLink(url: string) {
  if (isDesktopApp) void openInBrowser(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}
