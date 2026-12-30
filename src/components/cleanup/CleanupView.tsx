import { BrushCleaning, CopyCheck, FileWarning } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import type { DuplicateSearchState } from '../../hooks/useDuplicateSearch';
import { usePreparationStatus } from '../../hooks/useThumbnailPreparation';
import { useThumbnailUrl } from '../../hooks/useThumbnailUrl';
import { CLEANUP_LABELS, type CleanupGalleryId, type CleanupId } from '../../lib/cleanup';
import { currentGroups, wastedBytes } from '../../lib/duplicates';
import { formatBytes, formatCount } from '../../lib/format';
import { isDesktopApp } from '../../platform/desktop';
import type { MediaItem } from '../../types';
import { EmptyView } from '../EmptyStates';
import { Button } from '../ui/Button';

const GALLERIES: CleanupGalleryId[] = ['blurry', 'heavy', 'short', 'small', 'documents'];

interface CardProps {
  id: CleanupId;
  cover?: MediaItem;
  icon?: ReactNode;
  rank: number;
  detail: string;
  onOpen: (id: CleanupId) => void;
}

function Cover({ item, rank }: { item: MediaItem; rank: number }) {
  const url = useThumbnailUrl(item, rank);
  return url && <img src={url} alt="" draggable={false} className="size-full object-cover transition-opacity group-hover:opacity-90" />;
}

function CleanupCard({ id, cover, icon, rank, detail, onOpen }: CardProps) {
  const { title, summary } = CLEANUP_LABELS[id];
  return (
    <button type="button" onClick={() => onOpen(id)} className="group flex items-center gap-4 rounded-xl border border-line bg-surface p-3 text-left hover:border-line-strong">
      <span className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-tile text-faint [&_svg]:size-7 [&_svg]:stroke-[1.5]">
        {cover ? <Cover item={cover} rank={rank} /> : icon}
      </span>
      <span className="min-w-0">
        <span className="block font-display text-lg leading-snug font-semibold tracking-tight text-ink">{title}</span>
        <span className="mt-0.5 block text-sm leading-snug text-muted">{summary}</span>
        <span className="mt-1.5 block text-sm font-medium text-ink tabular-nums">{detail}</span>
      </span>
    </button>
  );
}

const sizeOf = (items: readonly MediaItem[]) => items.reduce((sum, item) => sum + item.size, 0);

function describeDuplicates(phase: DuplicateSearchState['phase'], extras: number, bytes: number): string {
  const found = extras > 0 ? `${formatCount(extras, 'copie')} en trop, ${formatBytes(bytes)}` : null;
  if (phase === 'searching') return found ? `${found} pour l’instant` : 'Recherche en cours…';
  if (phase === 'idle') return 'Pas encore cherchés';
  return found ?? (phase === 'stopped' ? 'Recherche arrêtée' : 'Aucun');
}

interface CleanupViewProps {
  search: DuplicateSearchState;
  cleanup: Record<CleanupGalleryId, MediaItem[]>;
  unreadable: readonly MediaItem[];
  /** Fichiers que MetaMap n'a pas pu ouvrir du tout. */
  unopened: number;
  keptCount: number;
  onUnkeep: () => void;
  onOpen: (id: CleanupId) => void;
}

/** Page Ménage : tout ce qu'on peut vouloir supprimer, par sorte. Rien n'est jamais supprimé d'ici. */
export function CleanupView({ search, cleanup, unreadable, unopened, keptCount, onUnkeep, onOpen }: CleanupViewProps) {
  const analysis = usePreparationStatus()?.analysis;
  const partial = isDesktopApp && analysis && analysis.done < analysis.total;
  const broken = unreadable.length + unopened;
  const groups = useMemo(() => currentGroups(search.found.groups, search.compared), [search.found.groups, search.compared]);
  const extras = groups.reduce((sum, group) => sum + group.items.length - 1, 0);
  const wasted = groups.reduce((sum, group) => sum + wastedBytes(group), 0);
  const galleries = GALLERIES.filter((id) => cleanup[id].length > 0 || (id === 'blurry' && isDesktopApp));

  return (
    <div className="px-4 pt-6 pb-16 select-none sm:px-6">
      <p className="mb-6 max-w-[68ch] leading-relaxed text-muted">
        De quoi faire de la place. Ouvrez une carte, regardez, puis choisissez : rien n’est coché d’avance, et ce que vous supprimez passe d’abord par la corbeille.
        {partial && ` L’analyse n’a vu que ${analysis.done.toLocaleString('fr-FR')} fichiers sur ${analysis.total.toLocaleString('fr-FR')} : les photos floues et les papiers se complètent au fur et à mesure.`}
      </p>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-4">
        <CleanupCard id="duplicates" cover={groups[0]?.items[0]} icon={<CopyCheck />} rank={0} detail={describeDuplicates(search.phase, extras, wasted)} onOpen={onOpen} />
        {galleries.map((id, index) => (
          <CleanupCard
            key={id}
            id={id}
            cover={cleanup[id][0]}
            icon={<BrushCleaning />}
            rank={index + 1}
            detail={cleanup[id].length > 0 ? `${formatCount(cleanup[id].length, 'élément')}, ${formatBytes(sizeOf(cleanup[id]))}` : partial ? 'Rien pour l’instant' : 'Aucune'}
            onOpen={onOpen}
          />
        ))}
        {broken > 0 && <CleanupCard id="unreadable" icon={<FileWarning />} rank={9} detail={`${formatCount(broken, 'fichier')}, ${formatBytes(sizeOf(unreadable))}`} onOpen={onOpen} />}
      </div>
      {keptCount > 0 && (
        <div className="mt-8 flex flex-wrap items-center gap-3 text-sm text-muted">
          <p>{formatCount(keptCount, 'élément que vous avez choisi de garder n’est plus proposé', 'éléments que vous avez choisi de garder ne sont plus proposés')} ici.</p>
          <Button size="sm" variant="ghost" onClick={onUnkeep}>
            Les proposer de nouveau
          </Button>
        </div>
      )}
    </div>
  );
}

/** Vue vide d'une sorte de fichiers. */
export function EmptyCleanup({ id }: { id: CleanupGalleryId }) {
  const analysis = usePreparationStatus()?.analysis;
  const partial = (id === 'blurry' || id === 'documents') && analysis && analysis.done < analysis.total;
  return (
    <EmptyView icon={<BrushCleaning />} title={id === 'blurry' ? 'Aucune photo floue à ce niveau' : 'Plus rien à trier ici'}>
      {partial
        ? `L’analyse n’a vu que ${analysis.done.toLocaleString('fr-FR')} fichiers sur ${analysis.total.toLocaleString('fr-FR')} : d’autres apparaîtront au fur et à mesure.`
        : id === 'blurry'
          ? 'Élargissez la recherche avec « Un peu floues », ou revenez à la page Ménage.'
          : 'Tout a été trié ou gardé.'}
    </EmptyView>
  );
}
