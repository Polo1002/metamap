import { ChartSpline, Compass } from 'lucide-react';
import { usePreparationStatus } from '../hooks/useThumbnailPreparation';
import { useThumbnailUrl } from '../hooks/useThumbnailUrl';
import { describeAnalysis } from '../lib/analysisStatus';
import { COLLECTION_GROUPS, type FilledCollection } from '../lib/collections';
import { formatCount } from '../lib/format';
import { analyseNow } from '../platform/desktop';
import type { MediaItem } from '../types';
import { EmptyView } from './EmptyStates';
import { Button } from './ui/Button';

function CollectionCard({ filled, rank, onOpen }: { filled: FilledCollection<MediaItem>; rank: number; onOpen: () => void }) {
  const url = useThumbnailUrl(filled.cover, rank);
  return (
    <button type="button" onClick={onOpen} className="group rounded-xl text-left">
      <span className="block aspect-[4/3] overflow-hidden rounded-xl bg-tile">
        {url && <img src={url} alt="" draggable={false} className="size-full object-cover transition-opacity group-hover:opacity-90" />}
      </span>
      <span className="mt-2 block truncate font-medium text-ink">{filled.collection.name}</span>
      <span className="block text-sm text-muted tabular-nums">{formatCount(filled.items.length, 'élément')}</span>
    </button>
  );
}

interface ExploreViewProps {
  /** null : pas encore de réponse de l'analyse. */
  collections: FilledCollection<MediaItem>[] | null;
  /** Réglage « analyser les photos ». */
  analysis: boolean;
  onResume: () => void;
  onOpen: (collectionId: string) => void;
  /** Ouvre le panneau Activité. */
  onDetails: () => void;
}

/** Page Explorer : collections faites toutes seules d'après ce que montrent les photos. */
export function ExploreView({ collections, analysis, onResume, onOpen, onDetails }: ExploreViewProps) {
  const status = usePreparationStatus();
  if (collections === null) return null;

  const progress = status?.analysis ?? null;
  const { hint, percent, canForce } = describeAnalysis(progress, analysis, status?.remaining);
  const action = analysis ? (
    canForce && (
      <Button size="sm" onClick={() => void analyseNow().catch(() => undefined)}>
        Analyser maintenant
      </Button>
    )
  ) : (
    <Button size="sm" onClick={onResume}>
      Reprendre l’analyse
    </Button>
  );

  if (collections.length === 0) {
    const finished = progress !== null && progress.total > 0 && progress.done >= progress.total;
    return (
      <EmptyView icon={<Compass />} title={finished ? 'Pas encore de collection' : 'Vos collections se préparent'} action={action}>
        {finished
          ? 'Une collection apparaît ici dès que trois photos se ressemblent : une plage, des chiens, des tickets…'
          : `MetaMap regarde vos photos sur ce Mac, sans internet, et les réunit ici par sujet : plages, animaux, repas, documents… ${hint}`}
      </EmptyView>
    );
  }

  let rank = 0;
  return (
    <div className="px-4 pt-4 pb-16 select-none sm:px-6">
      {(percent !== null || !analysis) && (
        <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="text-sm text-muted">{hint}</p>
          {action}
          {percent !== null && analysis && (
            <Button size="sm" variant="ghost" icon={<ChartSpline className="size-4" />} onClick={onDetails}>
              Détails
            </Button>
          )}
        </div>
      )}
      {COLLECTION_GROUPS.map((group) => {
        const cards = collections.filter(({ collection }) => collection.group === group);
        if (cards.length === 0) return null;
        return (
          <section key={group} className="mb-9">
            <h2 className="mb-3 font-display text-lg font-semibold tracking-tight">{group}</h2>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-x-4 gap-y-5">
              {cards.map((filled) => (
                <CollectionCard key={filled.collection.id} filled={filled} rank={rank++} onOpen={() => onOpen(filled.collection.id)} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
