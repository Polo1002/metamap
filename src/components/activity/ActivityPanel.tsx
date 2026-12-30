import { Check, ChevronDown, CircleStop, EyeOff, HardDrive, Pause, Play, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { averageSpeed, currentActivities, currentSpeed, forgetEnded, remainingSeconds, speedScale, speedSeries, subscribeActivities, type Activity } from '../../lib/activity';
import { formatCount, formatNumber } from '../../lib/format';
import type { QueueEntry } from '../../lib/importQueue';
import { basename, volumeOf } from '../../lib/paths';
import { formatElapsed, formatRemaining } from '../../lib/readingPace';
import { cn } from '../../lib/utils';
import { analyseNow } from '../../platform/desktop';
import { Button, IconButton } from '../ui/Button';
import { Segmented } from '../ui/Segmented';
import { SortableList } from '../ui/SortableList';
import { Curve } from './Curve';

export const useActivities = () => useSyncExternalStore(subscribeActivities, currentActivities);

/** Pourcentage entier, jamais 100 tant qu'il en reste ; null si la quantité n'est pas connue. */
export const percentOf = ({ done, total }: Pick<Activity, 'done' | 'total'>) => (total <= 0 ? null : done >= total ? 100 : Math.min(99, Math.floor((done / total) * 100)));

/** « 12 fichiers par seconde », « 34 fichiers par minute ». */
function describeSpeed(perSecond: number | undefined, unit: Activity['unit']): string {
  if (perSecond === undefined) return 'Mesure en cours…';
  const { factor, label } = speedScale(perSecond);
  const value = perSecond * factor;
  return `${formatNumber(value, value < 10 ? 1 : 0)} ${value < 2 ? unit[0] : unit[1]} ${label}`;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd className="truncate font-medium text-ink tabular-nums">{children}</dd>
    </div>
  );
}

const CURVES = [
  { value: 'speed', label: 'Vitesse' },
  { value: 'progress', label: 'Avancement' },
] as const;

/** Un travail en cours. Seul le premier est déplié d'office : la file d'attente reste ainsi à portée. */
function ActivityCard({ activity, now, first, onPause }: { activity: Activity; now: number; first: boolean; onPause?: () => void }) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? first;
  const detailsId = useId();
  const [curve, setCurve] = useState<'speed' | 'progress'>('speed');
  const { done, total, unit, samples, state } = activity;
  const percent = percentOf(activity);
  // L'analyse attend le secteur, par exemple : on peut la lancer quand même.
  const waits = state === 'paused';
  const speed = waits ? 0 : currentSpeed(samples);
  const remaining = remainingSeconds(activity);
  const pace = waits ? 'En attente' : describeSpeed(speed, unit);
  const series = speedSeries(samples);
  const scale = speedScale(Math.max(0, ...series.map(({ value }) => value)));
  const points = curve === 'speed' ? series.map(({ at, value }) => ({ at, value: value * scale.factor })) : samples.map((sample) => ({ at: sample.at, value: sample.done }));

  return (
    <section aria-label={activity.title} className="border-b border-line py-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate font-display text-lg leading-snug font-semibold tracking-tight" title={activity.title}>
            {activity.title}
          </h3>
          <p className="text-sm text-muted tabular-nums">{total > 0 ? `${formatNumber(done, 0)} sur ${formatCount(total, unit[0], unit[1])}` : (activity.note ?? 'Préparation…')}</p>
        </div>
        {activity.stop ? (
          <Button size="sm" icon={<CircleStop className="size-4" />} onClick={activity.stop}>
            Arrêter
          </Button>
        ) : (
          onPause && (
            <Button size="sm" icon={waits ? <Play className="size-4" /> : <Pause className="size-4" />} onClick={waits ? () => void analyseNow().catch(() => undefined) : onPause}>
              {waits ? 'Analyser maintenant' : 'Pause'}
            </Button>
          )
        )}
      </div>

      {percent !== null && (
        <div className="mt-3 flex items-center gap-3">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={activity.title}>
            <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${(done / total) * 100}%` }} />
          </div>
          <span className="w-10 text-right text-sm font-medium tabular-nums">{percent} %</span>
        </div>
      )}
      {total > 0 && activity.note && <p className="mt-2 text-sm text-muted">{activity.note}</p>}

      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setChoice(!open)}
        className="mt-2 -ml-1.5 flex items-center gap-1 rounded-md px-1.5 py-1 text-sm text-muted tabular-nums hover:text-ink"
      >
        <ChevronDown className={cn('size-4 transition-transform', !open && '-rotate-90')} aria-hidden />
        {open ? 'Nombres et courbe' : `${pace}${remaining === undefined ? '' : `, ${formatRemaining(remaining)}`}`}
      </button>
      {open && (
        <div id={detailsId}>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-3">
            <Fact label="Vitesse">{pace}</Fact>
            <Fact label="Temps restant">{remaining === undefined ? 'Pas encore connu' : formatRemaining(remaining)}</Fact>
            <Fact label="Restants">{total > 0 ? formatNumber(total - done, 0) : 'À compter'}</Fact>
            <Fact label="Commencé il y a">{formatElapsed((now - activity.startedAt) / 1000)}</Fact>
            {activity.facts.map(([label, value]) => (
              <Fact key={label} label={label}>
                {value}
              </Fact>
            ))}
          </dl>
          {activity.current && (
            <p className="mt-3 truncate text-sm text-muted" title={activity.current}>
              En cours : {activity.current}
            </p>
          )}

          <div className="mt-4 mb-4 flex items-center justify-between gap-2">
            <Segmented label="Courbe" value={curve} options={CURVES} onChange={setCurve} />
            <span className="text-[13px] text-muted">{curve === 'speed' ? `${unit[1]} ${scale.label}` : unit[1]}</span>
          </div>
          <Curve
            points={points}
            max={curve === 'progress' && total > 0 ? total : undefined}
            format={(value) => formatNumber(value, curve === 'speed' && value < 10 ? 1 : 0)}
            label={curve === 'speed' ? `Vitesse, ${unit[1]} ${scale.label}` : `Avancement, ${unit[1]}`}
          />
        </div>
      )}
    </section>
  );
}

const place = (path: string | null) => (path === null ? null : basename(volumeOf(path)) || 'Ce Mac');

function Section({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-b border-line py-5 last:border-0">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-display text-lg font-semibold tracking-tight">{title}</h3>
        {action}
      </div>
      {hint && <p className="mt-0.5 mb-2 text-sm text-muted">{hint}</p>}
      {children}
    </section>
  );
}

interface ActivityPanelProps {
  waiting: readonly QueueEntry[];
  onMove: (id: number, index: number) => void;
  onRemove: (id: number) => void;
  /** Dossiers racines dans l'ordre d'analyse (application Mac, analyse en marche). */
  analysisFolders: ReadonlyArray<{ root: string; count: number }>;
  onMoveAnalysis: (root: string, index: number) => void;
  onSkipAnalysis: (root: string) => void;
  onPauseAnalysis: () => void;
  onClose: () => void;
}

/**
 * Panneau « Activité » : chaque travail en cours avec ses nombres et ses courbes, la file d'attente des
 * dossiers, qu'on réordonne en direct, et l'ordre de l'analyse. La galerie reste utilisable à côté.
 */
export function ActivityPanel({ waiting, onMove, onRemove, analysisFolders, onMoveAnalysis, onSkipAnalysis, onPauseAnalysis, onClose }: ActivityPanelProps) {
  const activities = useActivities();
  const panelRef = useRef<HTMLElement>(null);
  /** Le clavier est dans le panneau, même si le bouton qui l'avait vient de disparaître. */
  const insideRef = useRef(true);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    panelRef.current?.focus();
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const leave = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) insideRef.current = false;
    };
    document.addEventListener('pointerdown', leave, true);
    return () => {
      clearInterval(timer);
      document.removeEventListener('pointerdown', leave, true);
    };
  }, []);
  // « Arrêter » disparaît avec son travail : sans cela, Échap ne fermerait plus le panneau.
  useEffect(() => {
    if (insideRef.current && document.activeElement === document.body) panelRef.current?.focus({ preventScroll: true });
  });

  const running = activities.filter(({ endedAt }) => endedAt === undefined);
  const ended = activities.filter(({ endedAt }) => endedAt !== undefined).reverse();

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-label="Activité"
      data-side-panel
      onFocus={() => (insideRef.current = true)}
      onBlur={({ relatedTarget }) => {
        if (relatedTarget && !panelRef.current?.contains(relatedTarget)) insideRef.current = false;
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        onClose();
      }}
      className="fixed inset-y-0 right-0 z-[45] flex w-[420px] max-w-full animate-slide-in-right flex-col border-l border-line bg-surface shadow-2xl outline-none"
    >
      <header className="flex h-16 shrink-0 items-center justify-between border-b border-line pr-3 pl-5">
        <h2 className="font-display text-xl font-semibold tracking-tight">Activité</h2>
        <IconButton label="Fermer" onClick={onClose}>
          <X />
        </IconButton>
      </header>

      <div className="scrollbar-thin flex-1 overflow-y-auto overscroll-contain px-5">
        {running.length === 0 && (
          <p className="border-b border-line py-8 text-center text-muted">Rien en cours. Les lectures, copies, recherches de doublons et analyses s’affichent ici, avec leur vitesse.</p>
        )}
        {running.map((activity, index) => (
          <ActivityCard key={activity.id} activity={activity} first={index === 0} now={Math.max(now, activity.samples.at(-1)?.at ?? 0)} onPause={activity.kind === 'analysis' ? onPauseAnalysis : undefined} />
        ))}

        {waiting.length > 0 && (
          <Section title="File d’attente" hint="Un dossier à la fois par disque ; des disques différents avancent ensemble.">
            <SortableList label="File d’attente" items={waiting} keyOf={({ id }) => String(id)} nameOf={({ label }) => label} onMove={(key, index) => onMove(Number(key), index)}>
              {(entry) => (
                <>
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  {entry.kind === 'folder' && (
                    <span className="inline-flex min-w-0 items-center gap-1 text-[13px] text-muted">
                      <HardDrive className="size-3.5 shrink-0" aria-hidden />
                      <span className="max-w-28 truncate">{place(entry.path)}</span>
                    </span>
                  )}
                  {entry.kind === 'task' ? (
                    <span className="pr-2 text-[13px] text-muted">Attend son tour</span>
                  ) : (
                    <IconButton label={`Retirer ${entry.label} de la file d’attente`} className="size-8" onClick={() => onRemove(entry.id)}>
                      <X />
                    </IconButton>
                  )}
                </>
              )}
            </SortableList>
          </Section>
        )}

        {analysisFolders.length > 0 && running.some(({ kind }) => kind === 'analysis') && (
          <Section title="Ordre de l’analyse" hint="La vue affichée passe d’abord, puis ces dossiers, de haut en bas.">
            <SortableList label="Ordre de l’analyse" items={analysisFolders} keyOf={({ root }) => root} nameOf={({ root }) => root} onMove={onMoveAnalysis}>
              {({ root, count }) => (
                <>
                  <span className="min-w-0 flex-1 truncate">{root}</span>
                  <span className="text-[13px] text-muted tabular-nums">{formatCount(count, 'fichier')}</span>
                  <IconButton label={`Ne pas analyser ${root}`} className="size-8" onClick={() => onSkipAnalysis(root)}>
                    <EyeOff />
                  </IconButton>
                </>
              )}
            </SortableList>
          </Section>
        )}

        {ended.length > 0 && (
          <Section
            title="Terminé"
            action={
              <Button size="sm" variant="ghost" onClick={forgetEnded}>
                Effacer
              </Button>
            }
          >
            <ul className="mt-1 flex flex-col gap-3">
              {ended.map((activity) => {
                const seconds = (activity.endedAt! - activity.startedAt) / 1000;
                const speed = seconds >= 1 ? averageSpeed(activity) : undefined;
                return (
                  <li key={activity.id} className="flex items-start gap-2.5">
                    {activity.state === 'finished' ? <Check className="mt-0.5 size-4 shrink-0 text-success" aria-label="Terminé" /> : <CircleStop className="mt-0.5 size-4 shrink-0 text-muted" aria-label="Arrêté" />}
                    <div className="min-w-0">
                      <p className="truncate">{activity.title}</p>
                      <p className="text-sm text-muted tabular-nums">
                        {activity.state === 'stopped' ? 'Arrêté à ' : ''}
                        {formatCount(activity.done, activity.unit[0], activity.unit[1])} en {seconds < 1 ? 'moins d’une seconde' : formatElapsed(seconds)}
                        {speed ? `, ${describeSpeed(speed, activity.unit)}` : ''}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Section>
        )}
      </div>
    </aside>
  );
}

/** Bas de la barre latérale : ce qui avance en ce moment ; un clic ouvre le panneau. */
export function ActivityButton({ onOpen }: { onOpen: () => void }) {
  const running = useActivities().filter(({ endedAt }) => endedAt === undefined);
  if (running.length === 0) return null;
  // Les vignettes accompagnent toujours l'analyse : elles ne passent devant rien.
  const main = running.find(({ kind }) => kind !== 'thumbnails' && kind !== 'analysis') ?? running.find(({ kind }) => kind === 'analysis') ?? running[0];
  const percent = percentOf(main);
  return (
    <button type="button" onClick={onOpen} title="Afficher le détail et les courbes" className="mb-2 block w-full rounded-lg px-3 py-2 text-left hover:bg-surface-2">
      <span className="flex items-baseline gap-2 text-sm">
        <span className="min-w-0 flex-1 truncate font-medium text-ink">{main.title}</span>
        <span className="text-[13px] text-muted tabular-nums">{main.state === 'paused' ? 'En attente' : percent === null ? '…' : `${percent} %`}</span>
      </span>
      <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-surface-3">
        <span className="block h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${percent ?? 0}%` }} />
      </span>
      {running.length > 1 && <span className="mt-1 block text-[13px] text-faint">{formatCount(running.length - 1, 'autre travail', 'autres travaux')} en cours</span>}
    </button>
  );
}
