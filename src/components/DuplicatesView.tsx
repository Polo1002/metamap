import { ChartSpline, CheckCircle2, ChevronLeft, CopyCheck, FolderCog, Loader2, RefreshCw, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Album, MediaItem } from '../types';
import type { Duplicates, MergeJob } from '../hooks/library/useDuplicates';
import type { DuplicateSearchState } from '../hooks/useDuplicateSearch';
import { albumsByItem, CONFLICT_TEXTS, describeMerge, planMerge, type MergePlan } from '../lib/duplicateMerge';
import { currentGroups, onSeveralVolumes, pickKeeper, wastedBytes, type DuplicateGroup } from '../lib/duplicates';
import { preferredRank, type FolderRules } from '../lib/folderRules';
import { formatBytes, formatCount, formatLongDate } from '../lib/format';
import type { ManualPlaces } from '../lib/manualPlaces';
import { cn } from '../lib/utils';
import { isDesktopApp } from '../platform/desktop';
import { useInView } from '../hooks/useInView';
import { useThumbnailUrl } from '../hooks/useThumbnailUrl';
import { DuplicateFoldersDialog } from './cleanup/FolderDialogs';
import { EmptyView } from './EmptyStates';
import { Button } from './ui/Button';

interface DuplicatesViewProps {
  /** Recherche en cours ou terminée ; elle continue quand on quitte la page. */
  search: DuplicateSearchState;
  /** Toute la bibliothèque, pour choisir des dossiers. */
  libraryItems: MediaItem[];
  rules: FolderRules;
  onRulesChange: (rules: FolderRules) => void;
  favorites: ReadonlySet<string>;
  albums: Album[];
  places: Readonly<ManualPlaces>;
  duplicates: Duplicates;
  /** Un dossier est en cours de lecture : rien n'est mis à la corbeille pendant ce temps. */
  reading: boolean;
  onOpen: (items: MediaItem[], item: MediaItem) => void;
  /** Ouvre le panneau Activité. */
  onDetails: () => void;
  onBack: () => void;
}

/** Groupes affichés d'un coup ; la suite vient en descendant dans la page. */
const PAGE = 30;
/** Copies montrées par groupe : certains en ont plus de cent. */
const MAX_CARDS = 8;

function CopyCard({ item, preview, keep, preferred, onKeep, onOpen }: { item: MediaItem; preview: string | null; keep: boolean; preferred: boolean; onKeep: () => void; onOpen: () => void }) {
  return (
    <li className={cn('flex w-[220px] shrink-0 flex-col overflow-hidden rounded-xl border bg-surface', keep ? 'border-accent/50 shadow-[0_0_0_1px_var(--color-accent)]' : 'border-line')}>
      <button type="button" onClick={onOpen} className="relative aspect-[4/3] bg-tile" aria-label={`Ouvrir ${item.name}`}>
        {preview && <img src={preview} alt="" className="size-full object-cover" draggable={false} />}
        {keep && (
          <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-on-accent">
            <CheckCircle2 className="size-3.5" />
            {preferred ? 'Gardée, dossier prioritaire' : 'Gardée'}
          </span>
        )}
      </button>
      <div className="flex flex-1 flex-col gap-0.5 px-3 pt-2 pb-3">
        <p className="truncate text-[15px] font-medium" title={item.name}>
          {item.name}
        </p>
        <p className="truncate text-[13px] text-muted" title={item.dir || item.root}>
          {item.dir || item.root}
        </p>
        <p className="text-[13px] text-faint">Modifiée le {formatLongDate(new Date(item.lastModified))}</p>
        {!keep && (
          <Button size="sm" variant="ghost" className="mt-1.5 -ml-2 self-start" onClick={onKeep}>
            Garder celle-ci
          </Button>
        )}
      </div>
    </li>
  );
}

interface GroupProps {
  group: DuplicateGroup;
  plan: MergePlan;
  disabled: boolean;
  preferred: readonly string[];
  onKeep: (id: string) => void;
  onMerge: () => void;
  onOpen: (item: MediaItem) => void;
}

function GroupSection({ group, plan, disabled, preferred, onKeep, onMerge, onOpen }: GroupProps) {
  const [open, setOpen] = useState(false);
  // Les copies sont identiques : une seule miniature sert à toutes.
  const preview = useThumbnailUrl(plan.keeper, 1);
  const cards = [plan.keeper, ...plan.extras];
  const shown = open ? cards : cards.slice(0, MAX_CARDS);
  const gains = describeMerge(plan);
  return (
    <section aria-label={`Doublons de ${plan.keeper.name}`}>
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="font-display text-lg font-semibold tracking-tight">{plan.keeper.name}</h3>
        <span className="text-sm text-muted">
          {group.items.length} copies de {formatBytes(group.items[0].size)}
        </span>
        {!plan.conflicts.includes('different') && (
          <Button size="sm" variant="ghost" className="ml-auto" disabled={disabled} onClick={onMerge}>
            {plan.extras.length === 1 ? 'Mettre l’autre copie à la corbeille' : 'Mettre les autres copies à la corbeille'}
          </Button>
        )}
      </div>
      {plan.conflicts.map((conflict) => (
        <p key={conflict} className="mb-2 flex items-start gap-2 text-sm text-danger">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span>À vérifier. {CONFLICT_TEXTS[conflict]}</span>
        </p>
      ))}
      {gains.length > 0 && <p className="mb-3 text-sm text-muted">La copie gardée reprendra des autres : {gains.join(', ')}.</p>}
      <ul className="scrollbar-thin flex gap-3 overflow-x-auto pb-1">
        {shown.map((item) => (
          <CopyCard key={item.id} item={item} preview={preview} keep={item.id === plan.keeper.id} preferred={preferredRank(item.id, preferred) !== Infinity} onKeep={() => onKeep(item.id)} onOpen={() => onOpen(item)} />
        ))}
        {shown.length < cards.length && (
          <li className="flex w-[160px] shrink-0 items-center justify-center rounded-xl border border-dashed border-line-strong">
            <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
              Voir les {cards.length - shown.length} autres
            </Button>
          </li>
        )}
      </ul>
    </section>
  );
}

/** Demande la suite de la liste quand le bas de la page approche. */
function LoadMore({ onVisible }: { onVisible: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const visible = useInView(ref);
  const callback = useRef(onVisible);
  useEffect(() => {
    callback.current = onVisible;
  });
  useEffect(() => {
    if (visible) callback.current();
  }, [visible]);
  return <div ref={ref} className="h-px" />;
}

/**
 * Doublons : la même photo ou vidéo enregistrée plusieurs fois. Une copie est gardée par groupe
 * (choisie d'office, modifiable) et reprend ce que les autres ont en plus ; les autres vont à la
 * corbeille de MetaMap, d'où on les restaure ou les supprime.
 */
export default function DuplicatesView({ search: searching, libraryItems, rules, onRulesChange, favorites, albums, places, duplicates, reading, onOpen, onDetails, onBack }: DuplicatesViewProps) {
  const { found, compared: items, progress, phase, search, ensure } = searching;
  /** Copie choisie à la main dans un groupe (sinon, celle proposée par MetaMap). */
  const [chosen, setChosen] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [onlyConflicts, setOnlyConflicts] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [choosingFolders, setChoosingFolders] = useState(false);

  // Recherche lancée à l'ouverture de la page.
  useEffect(() => {
    queueMicrotask(ensure);
  }, [ensure]);

  const { status, different, merge, stop } = duplicates;
  const albumsOf = useMemo(() => albumsByItem(albums), [albums]);
  const severalVolumes = useMemo(() => onSeveralVolumes(items), [items]);
  // Les groupes suivent la bibliothèque : une copie mise à la corbeille en sort aussitôt.
  const groups = useMemo(() => currentGroups(found.groups, items), [found.groups, items]);
  const planned = useMemo(() => {
    const hasCompanions = (id: string) => (found.facts.get(id)?.companions.length ?? 0) > 0;
    const context = { favorites, albums: albumsOf, places, facts: found.facts, different, desktop: isDesktopApp, now: new Date() };
    return groups.map((group) => {
      const picked = chosen.get(group.key);
      const keeper = group.items.find((item) => item.id === picked) ?? pickKeeper(group, hasCompanions, rules.preferred);
      return { group, plan: planMerge(group, keeper, context) };
    });
  }, [albumsOf, chosen, different, favorites, found.facts, groups, places, rules.preferred]);

  const toCheck = planned.filter(({ plan }) => plan.conflicts.length > 0);
  const safe = planned.filter(({ plan }) => plan.conflicts.length === 0);
  const extraCount = safe.reduce((sum, { plan }) => sum + plan.extras.length, 0);
  const extraBytes = safe.reduce((sum, { group }) => sum + wastedBytes(group), 0);
  const jobOf = (plan: MergePlan): MergeJob => ({ plan, before: found.facts.get(plan.keeper.id)?.details ?? null });
  const blocked = reading || status !== null;
  const active = phase === 'searching';
  const stopped = phase === 'stopped';
  const listed = onlyConflicts && toCheck.length > 0 ? toCheck : planned;

  const relaunch = () => void search(true);
  const hasRules = rules.ignored.length + rules.preferred.length > 0;
  const foldersButton = (
    <Button variant="ghost" icon={<FolderCog className="size-4" />} onClick={() => setChoosingFolders(true)}>
      Dossiers…
    </Button>
  );
  const dialog = choosingFolders && (
    <DuplicateFoldersDialog
      items={libraryItems}
      rules={rules}
      onChange={onRulesChange}
      onClose={() => {
        setChoosingFolders(false);
        ensure();
      }}
    />
  );
  const back = (
    <Button size="sm" variant="ghost" className="-ml-3" icon={<ChevronLeft className="size-4" />} onClick={onBack}>
      Ménage
    </Button>
  );

  if (planned.length === 0 && active) {
    return (
      <div className="px-4 pt-1 sm:px-6">
        {back}
        <div className="mx-auto flex max-w-md flex-col items-center px-6 py-20 text-center">
          <Loader2 className="mb-4 size-8 animate-spin text-accent" />
          <h2 className="font-display text-xl font-semibold tracking-tight">Recherche des doublons…</h2>
          <p className="mt-2 text-muted tabular-nums">
            {progress.total === 0 ? 'Préparation…' : `${formatCount(progress.done, 'fichier comparé', 'fichiers comparés')} sur ${progress.total.toLocaleString('fr-FR')}`}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Button onClick={searching.stop}>Arrêter</Button>
            <Button variant="ghost" icon={<ChartSpline className="size-4" />} onClick={onDetails}>
              Détails
            </Button>
            {foldersButton}
          </div>
        </div>
        {dialog}
      </div>
    );
  }

  if (planned.length === 0) {
    return (
      <div className="px-4 pt-1 sm:px-6">
        {back}
        {dialog}
        <EmptyView
          icon={<CopyCheck />}
          title={stopped ? 'Recherche arrêtée' : 'Aucun doublon'}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button icon={<RefreshCw className="size-4" />} onClick={() => (stopped ? void search() : relaunch())}>
                {stopped ? 'Reprendre la recherche' : 'Relancer la recherche'}
              </Button>
              {foldersButton}
            </div>
          }
        >
          {stopped
            ? `Aucun doublon parmi les ${progress.done.toLocaleString('fr-FR')} fichiers déjà comparés, sur ${progress.total.toLocaleString('fr-FR')}.`
            : severalVolumes
              ? 'Aucun disque ne contient deux fois la même photo. Les copies gardées sur un autre disque ne comptent pas : elles servent de sauvegarde.'
              : `Les ${items.length.toLocaleString('fr-FR')} photos et vidéos comparées sont toutes différentes.`}
        </EmptyView>
      </div>
    );
  }

  return (
    <div className="px-4 pt-1 pb-16 sm:px-6">
      {back}
      {dialog}
      <div className="sticky top-[65px] z-10 -mx-4 mb-6 border-b border-line bg-paper/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="font-medium" aria-live="polite">
              {extraCount > 0 ? `${formatCount(extraCount, 'copie')} en trop, ${formatBytes(extraBytes)}` : 'Aucune copie à mettre à la corbeille d’office'}
              {toCheck.length > 0 && ` et ${formatCount(toCheck.length, 'groupe')} à vérifier`}
            </p>
            <p className="text-sm text-muted tabular-nums">
              {status?.stopping
                ? 'Arrêt… Le groupe commencé se termine, les autres ne bougent pas.'
                : status
                  ? `Vérification et mise à la corbeille : ${status.done.toLocaleString('fr-FR')} sur ${status.total.toLocaleString('fr-FR')}`
                  : active
                    ? `Recherche en cours : ${formatCount(progress.done, 'fichier comparé', 'fichiers comparés')} sur ${progress.total.toLocaleString('fr-FR')}`
                    : stopped
                      ? `Recherche arrêtée : ${formatCount(progress.done, 'fichier comparé', 'fichiers comparés')} sur ${progress.total.toLocaleString('fr-FR')}.`
                      : reading
                        ? 'Un dossier est en cours de lecture : la mise à la corbeille sera possible à la fin.'
                        : `Fichiers au contenu identique. Celui qu’on garde reprend ${isDesktopApp ? 'favori, albums, lieu ajouté et la plus ancienne date' : 'favori, albums et lieu ajouté'}.`}
              {!status && !active && severalVolumes && ' Les copies gardées sur un autre disque ne sont pas touchées.'}
              {!status && !active && hasRules && ' Vos règles de dossiers sont appliquées.'}
            </p>
          </div>
          {toCheck.length > 0 && (
            <Button variant="ghost" aria-pressed={onlyConflicts} onClick={() => setOnlyConflicts((value) => !value)}>
              {onlyConflicts ? 'Tout afficher' : 'Voir les groupes à vérifier'}
            </Button>
          )}
          {foldersButton}
          {active || status ? (
            <>
              <Button variant="ghost" icon={<ChartSpline className="size-4" />} onClick={onDetails}>
                Détails
              </Button>
              <Button disabled={status?.stopping} onClick={status ? stop : searching.stop}>
                Arrêter
              </Button>
            </>
          ) : (
            <Button variant="ghost" icon={<RefreshCw className="size-4" />} onClick={() => (stopped ? void search() : relaunch())}>
              {stopped ? 'Reprendre' : 'Relancer'}
            </Button>
          )}
          {extraCount > 0 && (
            <Button variant="primary" icon={<Trash2 className="size-4" />} disabled={blocked || active} onClick={() => void merge(safe.map(({ plan }) => jobOf(plan)))}>
              {extraCount === 1 ? 'Mettre la copie en trop à la corbeille' : `Mettre les ${extraCount.toLocaleString('fr-FR')} copies en trop à la corbeille`}
            </Button>
          )}
        </div>
        {(status ?? (active ? progress : null)) && (
          <div className="mt-3 h-1 overflow-hidden rounded-full bg-surface-3">
            <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${((status ?? progress).done / Math.max(1, (status ?? progress).total)) * 100}%` }} />
          </div>
        )}
      </div>

      <div className="flex flex-col gap-8">
        {listed.slice(0, shown).map(({ group, plan }) => (
          <GroupSection
            key={group.key}
            group={group}
            plan={plan}
            disabled={blocked}
            preferred={rules.preferred}
            onKeep={(id) => setChosen((previous) => new Map(previous).set(group.key, id))}
            onMerge={() => void merge([jobOf(plan)])}
            onOpen={(item) => onOpen(group.items, item)}
          />
        ))}
      </div>
      {shown < listed.length && <LoadMore key={shown} onVisible={() => setShown((count) => count + PAGE)} />}
    </div>
  );
}
