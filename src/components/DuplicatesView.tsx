import { CheckCircle2, CopyCheck, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Album, MediaItem } from '../types';
import { groupByFingerprint, onSeveralVolumes, pickKeeper, sameSizeCandidates, wastedBytes, type DuplicateGroup } from '../lib/duplicates';
import { fingerprintItems } from '../lib/fingerprint';
import { formatBytes, formatCount, formatLongDate } from '../lib/format';
import { cn } from '../lib/utils';
import { useThumbnailUrl } from '../hooks/useThumbnailUrl';
import { EmptyView } from './EmptyStates';
import { Button } from './ui/Button';

interface DuplicatesViewProps {
  /** Éléments visibles hors corbeille. */
  items: MediaItem[];
  favorites: ReadonlySet<string>;
  albums: Album[];
  onOpen: (items: MediaItem[], item: MediaItem) => void;
  onTrash: (ids: string[]) => void;
}

type Progress = { done: number; total: number } | null;

function CopyCard({ item, keep, onKeep, onOpen }: { item: MediaItem; keep: boolean; onKeep: () => void; onOpen: () => void }) {
  const url = useThumbnailUrl(item, 1);
  return (
    <li className={cn('flex w-[220px] shrink-0 flex-col overflow-hidden rounded-xl border bg-surface', keep ? 'border-accent/50 shadow-[0_0_0_1px_var(--color-accent)]' : 'border-line')}>
      <button type="button" onClick={onOpen} className="relative aspect-[4/3] bg-tile" aria-label={`Ouvrir ${item.name}`}>
        {url && <img src={url} alt="" className="size-full object-cover" draggable={false} />}
        {keep && (
          <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-on-accent">
            <CheckCircle2 className="size-3.5" />
            Gardée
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

/**
 * Doublons : la même photo ou vidéo enregistrée plusieurs fois. Une copie est gardée par groupe
 * (choisie d'office, modifiable) ; les autres peuvent aller à la corbeille de MetaMap, d'où on les
 * restaure ou les supprime.
 */
export default function DuplicatesView({ items, favorites, albums, onOpen, onTrash }: DuplicatesViewProps) {
  const [fingerprints, setFingerprints] = useState<ReadonlyMap<string, string | null> | null>(null);
  const [progress, setProgress] = useState<Progress>(null);
  /** Copie choisie à la main dans un groupe (sinon, celle proposée par MetaMap). */
  const [chosen, setChosen] = useState<ReadonlyMap<string, string>>(() => new Map());
  const abortRef = useRef<AbortController | null>(null);
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  });

  const analyse = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const candidates = sameSizeCandidates(itemsRef.current).flat();
    setProgress({ done: 0, total: candidates.length });
    const result = await fingerprintItems(candidates, { signal: controller.signal, onProgress: (done) => setProgress({ done, total: candidates.length }) });
    if (abortRef.current !== controller) return;
    abortRef.current = null;
    setFingerprints(result);
    setProgress(null);
  }, []);

  useEffect(() => {
    // Recherche lancée à l'ouverture de la page (les fichiers déjà comparés ne sont pas relus).
    queueMicrotask(() => void analyse());
    return () => abortRef.current?.abort();
  }, [analyse]);

  // Les groupes suivent la bibliothèque : une copie mise à la corbeille en sort aussitôt.
  const groups = useMemo(() => (fingerprints ? groupByFingerprint(sameSizeCandidates(items), fingerprints) : []), [items, fingerprints]);
  const severalVolumes = useMemo(() => onSeveralVolumes(items), [items]);
  const inAlbums = useMemo(() => new Set(albums.flatMap((album) => album.mediaIds)), [albums]);
  const keeperOf = useCallback(
    (group: DuplicateGroup) => {
      const picked = chosen.get(group.key);
      return group.items.find((item) => item.id === picked) ?? pickKeeper(group, { favorites, inAlbums });
    },
    [chosen, favorites, inAlbums],
  );
  const extraIds = (group: DuplicateGroup) => {
    const keeper = keeperOf(group);
    return group.items.filter((item) => item.id !== keeper.id).map((item) => item.id);
  };
  const extraCount = groups.reduce((sum, group) => sum + group.items.length - 1, 0);
  const extraBytes = groups.reduce((sum, group) => sum + wastedBytes(group), 0);

  if (progress) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center px-6 py-24 text-center">
        <Loader2 className="mb-4 size-8 animate-spin text-accent" />
        <h2 className="font-display text-xl font-semibold tracking-tight">Recherche des doublons…</h2>
        <p className="mt-2 text-muted tabular-nums">
          {progress.total === 0 ? 'Préparation…' : `Comparaison du contenu : ${progress.done.toLocaleString('fr-FR')} fichier${progress.done > 1 ? 's' : ''} sur ${progress.total.toLocaleString('fr-FR')}`}
        </p>
        <div className="mt-4 h-1.5 w-64 overflow-hidden rounded-full bg-surface-3">
          <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
        </div>
        <Button variant="ghost" className="mt-5" onClick={() => abortRef.current?.abort()}>
          Arrêter
        </Button>
      </div>
    );
  }

  if (!fingerprints) return null;

  if (groups.length === 0) {
    return (
      <EmptyView
        icon={<CopyCheck />}
        title="Aucun doublon"
        action={
          <Button icon={<RefreshCw className="size-4" />} onClick={() => void analyse()}>
            Relancer la recherche
          </Button>
        }
      >
        {severalVolumes
          ? 'Aucun disque ne contient deux fois la même photo. Les copies gardées sur un autre disque ne comptent pas : elles servent de sauvegarde.'
          : `Les ${items.length.toLocaleString('fr-FR')} photos et vidéos affichées sont toutes différentes.`}
      </EmptyView>
    );
  }

  return (
    <div className="px-4 pt-2 pb-16 sm:px-6">
      <div className="sticky top-16 z-10 -mx-4 mb-6 flex flex-wrap items-center gap-3 border-b border-line bg-paper/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {formatCount(groups.length, 'groupe')} de doublons : {formatCount(extraCount, 'copie')} en trop, {formatBytes(extraBytes)}
          </p>
          <p className="text-sm text-muted">
            Fichiers identiques octet pour octet, quel que soit leur nom ou leur dossier.
            {severalVolumes && ' Chaque disque est comparé à part : les copies gardées sur un autre disque ne sont pas touchées.'}
          </p>
        </div>
        <Button variant="ghost" icon={<RefreshCw className="size-4" />} onClick={() => void analyse()}>
          Relancer
        </Button>
        <Button variant="primary" icon={<Trash2 className="size-4" />} onClick={() => onTrash(groups.flatMap(extraIds))}>
          {extraCount === 1 ? 'Mettre la copie en trop à la corbeille' : `Mettre les ${extraCount.toLocaleString('fr-FR')} copies en trop à la corbeille`}
        </Button>
      </div>

      <div className="flex flex-col gap-8">
        {groups.map((group) => {
          const keeper = keeperOf(group);
          return (
            <section key={group.key} aria-label={`Doublons de ${keeper.name}`}>
              <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 className="font-display text-lg font-semibold tracking-tight">{keeper.name}</h3>
                <span className="text-sm text-muted">
                  {group.items.length} copies de {formatBytes(group.items[0].size)}
                </span>
                <Button size="sm" variant="ghost" className="ml-auto" onClick={() => onTrash(extraIds(group))}>
                  {group.items.length === 2 ? 'Mettre l’autre copie à la corbeille' : 'Mettre les autres copies à la corbeille'}
                </Button>
              </div>
              <ul className="scrollbar-thin flex gap-3 overflow-x-auto pb-1">
                {group.items.map((item) => (
                  <CopyCard
                    key={item.id}
                    item={item}
                    keep={item.id === keeper.id}
                    onKeep={() => setChosen((previous) => new Map(previous).set(group.key, item.id))}
                    onOpen={() => onOpen(group.items, item)}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
