import { useEffect, useState } from 'react';
import { usePreparationStatus } from '../../hooks/useThumbnailPreparation';
import { describeAnalysis } from '../../lib/analysisStatus';
import { formatBytes, formatCount } from '../../lib/format';
import { analyseNow, analysisInfo, clearAnalysis, pauseAnalysis, type AnalysisInfo } from '../../platform/desktop';
import { Button } from '../ui/Button';
import { useDialogs } from '../ui/Dialog';
import { useToast } from '../ui/Toaster';
import { SettingRow } from './parts';

/** Application Mac : avancement de l'analyse des photos, pause, et effacement des résultats. */
export function AnalysisSettings({ enabled, onChange }: { enabled: boolean; onChange: (enabled: boolean) => void }) {
  const status = usePreparationStatus();
  const notify = useToast();
  const { confirm } = useDialogs();
  const [info, setInfo] = useState<AnalysisInfo | null>(null);
  const [busy, setBusy] = useState(false);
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
      setInfo({ count: 0, unreadable: 0, bytes: 0 });
    } catch {
      notify({ tone: 'error', title: 'L’analyse n’a pas pu être effacée' });
    } finally {
      setBusy(false);
    }
  };

  const unreadable = info && info.unreadable > 0 ? ` ${formatCount(info.unreadable, 'fichier n’a pas pu être lu', 'fichiers n’ont pas pu être lus')} par macOS.` : '';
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
