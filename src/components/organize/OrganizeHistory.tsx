import { Undo2 } from 'lucide-react';
import type { Organizer, OrganizeStatus } from '../../hooks/library/useOrganizer';
import { formatCount } from '../../lib/format';
import { basename } from '../../lib/paths';
import { Button } from '../ui/Button';
import { useDialogs } from '../ui/Dialog';

/** Avancée d'un rangement, ou de sa remise en place. */
export function OrganizeProgress({ status, onCancel }: { status: OrganizeStatus; onCancel: () => void }) {
  const percent = status.total > 0 ? Math.round((status.done / status.total) * 100) : 0;
  return (
    <section aria-live="polite" className="rounded-2xl border border-line bg-surface px-5 py-4">
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{status.kind === 'undo' ? `Remise en place dans « ${status.folder} »` : `Rangement de « ${status.folder} »`}</p>
          <p className="text-sm text-muted tabular-nums">
            {status.done.toLocaleString('fr-FR')} sur {formatCount(status.total, 'fichier')}
          </p>
        </div>
        <Button size="sm" onClick={onCancel}>
          Arrêter
        </Button>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Avancée">
        <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${percent}%` }} />
      </div>
    </section>
  );
}

const dateFormat = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short' });

/** Rangements déjà faits, qui peuvent être annulés même après avoir quitté MetaMap. */
export function OrganizeHistory({ organizer }: { organizer: Organizer }) {
  const dialogs = useDialogs();
  if (organizer.history.length === 0) return null;
  return (
    <section className="rounded-2xl border border-line bg-surface px-5 py-4">
      <h2 className="font-display text-lg font-semibold tracking-tight">Rangements faits</h2>
      <p className="mt-1 max-w-[64ch] text-sm leading-relaxed text-muted">Chaque rangement peut être annulé : ses fichiers retournent dans leur dossier d’origine.</p>
      <ul className="mt-2 divide-y divide-line">
        {organizer.history.map((entry) => (
          <li key={entry.id} className="flex flex-wrap items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium" title={entry.root}>
                {basename(entry.label)}
              </p>
              <p className="text-sm text-muted tabular-nums">
                {dateFormat.format(entry.date)}, {formatCount(entry.files, 'fichier')}
                {!entry.finished && ' (interrompu avant la fin)'}
              </p>
            </div>
            <Button
              size="sm"
              icon={<Undo2 className="size-4" />}
              disabled={organizer.status !== null}
              onClick={async () => {
                const sure = await dialogs.confirm({
                  title: `Remettre ${formatCount(entry.files, 'fichier')} en place ?`,
                  message: `Les fichiers rangés le ${dateFormat.format(entry.date)} retourneront dans leur dossier d’origine. Ceux que vous avez modifiés ou déplacés depuis resteront où ils sont.`,
                  confirmLabel: 'Remettre en place',
                });
                if (sure) void organizer.undo(entry);
              }}
            >
              Remettre en place
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
