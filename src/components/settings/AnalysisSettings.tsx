import { useEffect, useState } from 'react';
import { refreshAnalysis, usePreparationStatus } from '../../hooks/useThumbnailPreparation';
import { describeAnalysis } from '../../lib/analysisStatus';
import { formatBytes, formatCount } from '../../lib/format';
import { analyseNow, analysisInfo, clearAnalysis, pauseAnalysis, type AnalysisInfo } from '../../platform/desktop';
import type { AnalysisOptions, AnalysisPace, MediaItem } from '../../types';
import { AnalysisFoldersDialog } from '../cleanup/FolderDialogs';
import { Button } from '../ui/Button';
import { useDialogs } from '../ui/Dialog';
import { Segmented } from '../ui/Segmented';
import { Switch } from '../ui/Switch';
import { useToast } from '../ui/Toaster';
import { SettingRow } from './parts';

const PACES: ReadonlyArray<{ value: AnalysisPace; label: string }> = [
  { value: 'discreet', label: 'Discrète' },
  { value: 'normal', label: 'Normale' },
  { value: 'fast', label: 'Rapide' },
];
const PACE_HINTS: Record<AnalysisPace, string> = {
  discreet: 'Un fichier à la fois : le Mac reste libre pour le reste.',
  normal: 'Quelques fichiers à la fois, sans gêner ce que vous faites.',
  fast: 'Deux fois plus de fichiers à la fois : à choisir quand vous n’utilisez pas le Mac.',
};

export interface AnalysisSettingsProps {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  options: AnalysisOptions;
  onOptionsChange: (options: AnalysisOptions) => void;
  libraryItems: MediaItem[];
  /** Dossiers que l'analyse ne regarde pas. */
  unanalysed: readonly string[];
  onAnalysedChange: (dir: string, analysed: boolean) => void;
  /** Ouvre le panneau Activité. */
  onDetails: () => void;
}

/** Application Mac : réglages de l'analyse des photos, avancement, pause, et effacement des résultats. */
export function AnalysisSettings({ enabled, onChange, options, onOptionsChange, libraryItems, unanalysed, onAnalysedChange, onDetails }: AnalysisSettingsProps) {
  const status = usePreparationStatus();
  const notify = useToast();
  const { confirm } = useDialogs();
  const [info, setInfo] = useState<AnalysisInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [choosingFolders, setChoosingFolders] = useState(false);
  const set = (patch: Partial<AnalysisOptions>) => onOptionsChange({ ...options, ...patch });
  const { hint, percent, canForce } = describeAnalysis(status?.analysis ?? null, enabled, status?.remaining);
  const analysed = status?.analysis.done ?? 0;

  // La place occupée suit l'avancement, sans la redemander à chaque photo.
  const step = Math.floor(analysed / 200);
  useEffect(() => {
    let cancelled = false;
    analysisInfo()
      .then((next) => {
        if (!cancelled) setInfo(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [step, status?.analysis.running]);

  const pause = () => {
    onChange(false);
    pauseAnalysis().catch(() => undefined);
  };

  const erase = async () => {
    const confirmed = await confirm({
      title: 'Effacer l’analyse ?',
      message: 'Vos photos ne sont pas touchées. L’analyse se met en pause ; pour la retrouver, il faudra revoir toutes les photos.',
      confirmLabel: 'Effacer',
      danger: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      onChange(false);
      await clearAnalysis();
      refreshAnalysis();
      setInfo({ count: 0, unreadable: 0, bytes: 0 });
    } catch {
      notify({ tone: 'error', title: 'L’analyse n’a pas pu être effacée' });
    } finally {
      setBusy(false);
    }
  };

  const unreadable = info && info.unreadable > 0 ? ` ${formatCount(info.unreadable, 'fichier n’a pas pu être lu', 'fichiers n’ont pas pu être lus')} par macOS : voir l’onglet Ménage.` : '';
  return (
    <>
      <SettingRow
        label="Avancement"
        hint={
          <>
            <span aria-live="polite">{hint}</span>
            {percent !== null && (
              <div className="mt-2 h-1.5 max-w-sm overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Photos analysées">
                <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${percent}%` }} />
              </div>
            )}
          </>
        }
        control={
          <div className="flex flex-wrap gap-2">
            {percent !== null && enabled && (
              <Button size="sm" variant="ghost" onClick={onDetails}>
                Détails
              </Button>
            )}
            {canForce && (
              <Button size="sm" onClick={() => void analyseNow().catch(() => undefined)}>
                Analyser maintenant
              </Button>
            )}
            {enabled ? (
              <Button size="sm" onClick={pause}>
                Mettre en pause
              </Button>
            ) : (
              <Button size="sm" onClick={() => onChange(true)}>
                Reprendre
              </Button>
            )}
          </div>
        }
      />
      <SettingRow label="Vitesse" hint={PACE_HINTS[options.pace]} control={<Segmented label="Vitesse de l’analyse" value={options.pace} options={PACES} onChange={(pace) => set({ pace })} />} />
      <SettingRow
        label="Continuer sur batterie"
        hint="Sinon, elle attend que le Mac soit branché. Elle s’arrête toujours en mode économie d’énergie."
        control={<Switch checked={options.onBattery} label="Continuer l’analyse sur batterie" onChange={(onBattery) => set({ onBattery })} />}
      />
      <SettingRow
        label="Lire le texte des photos"
        hint="Panneaux, tickets, documents. C’est l’étape la plus longue : sans elle, l’analyse va environ deux fois plus vite, et le texte pourra être lu plus tard."
        control={<Switch checked={options.text} label="Lire le texte des photos" onChange={(text) => set({ text })} />}
      />
      <SettingRow
        label="Analyser les vidéos"
        hint="Chaque vidéo est jugée sur une seule image."
        control={<Switch checked={options.videos} label="Analyser les vidéos" onChange={(videos) => set({ videos })} />}
      />
      <SettingRow
        label="Dossiers à analyser"
        hint={unanalysed.length === 0 ? 'Tous les dossiers ouverts dans MetaMap.' : `Tous, sauf ${unanalysed.length === 1 ? `« ${unanalysed[0]} »` : formatCount(unanalysed.length, 'dossier')}.`}
        control={
          <Button size="sm" disabled={libraryItems.length === 0} onClick={() => setChoosingFolders(true)}>
            Choisir…
          </Button>
        }
      />
      {choosingFolders && <AnalysisFoldersDialog items={libraryItems} unanalysed={unanalysed} onChange={onAnalysedChange} onClose={() => setChoosingFolders(false)} />}
      <SettingRow
        label="Résultats enregistrés"
        hint={info === null ? 'Calcul…' : info.count === 0 ? 'Aucun pour l’instant.' : `${formatCount(info.count, 'photo ou vidéo', 'photos et vidéos')}, ${formatBytes(info.bytes)} sur ce Mac.${unreadable}`}
        control={
          <Button size="sm" variant="danger-soft" disabled={busy || !info?.count} onClick={() => void erase()}>
            Effacer
          </Button>
        }
      />
    </>
  );
}
