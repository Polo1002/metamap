import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { endActivity, reportActivity } from '../lib/activity';
import type { CopyFacts } from '../lib/duplicateMerge';
import { byWastedBytes, type DuplicateGroup } from '../lib/duplicates';
import { forgetFacts, searchDuplicates } from '../lib/duplicateSearch';
import { formatNumber } from '../lib/format';
import { isExcluded } from '../lib/paths';
import { isDesktopApp, stopDuplicates } from '../platform/desktop';
import type { MediaItem } from '../types';

/**
 * Recherche des doublons, gardée au niveau de l'application : elle continue quand on change d'onglet, et
 * ses résultats sont encore là au retour.
 */

/** idle : jamais lancée ; stopped : arrêtée par l'utilisateur, ce qui est trouvé reste affiché. */
type Phase = 'idle' | 'searching' | 'stopped' | 'done';

export interface DuplicateFindings {
  groups: DuplicateGroup[];
  facts: ReadonlyMap<string, CopyFacts>;
}

const NOTHING: DuplicateFindings = { groups: [], facts: new Map() };
/** Intervalle entre deux mises à jour de la page pendant la recherche. */
const REFRESH_MS = 400;
const ACTIVITY = 'doublons:recherche';

/** `items` : éléments de la galerie ; `ignored` : dossiers où l'on ne cherche pas de doublons. */
export function useDuplicateSearch(items: readonly MediaItem[], ignored: readonly string[]) {
  const [found, setFound] = useState<DuplicateFindings>(NOTHING);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [phase, setPhase] = useState<Phase>('idle');
  const controllerRef = useRef<AbortController | null>(null);

  const compared = useMemo(() => (ignored.length === 0 ? items : items.filter((item) => !isExcluded(item.id, ignored))), [items, ignored]);
  const comparedRef = useRef(compared);
  const ignoredRef = useRef(ignored);
  const phaseRef = useRef(phase);
  /** Ce sur quoi portait la dernière recherche. */
  const searchedRef = useRef<{ compared: readonly MediaItem[]; ignored: readonly string[] } | null>(null);
  useEffect(() => {
    comparedRef.current = compared;
    ignoredRef.current = ignored;
    phaseRef.current = phase;
  });

  /** L'arrêt est immédiat : ce que le Mac renverrait encore est ignoré. */
  const stop = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    controllerRef.current = null;
    controller.abort();
    if (isDesktopApp) void stopDuplicates().catch(() => undefined);
    endActivity(ACTIVITY, 'stopped');
    setPhase('stopped');
  }, []);

  /** `fresh` : relit aussi les étiquettes et les fichiers d'informations, qui ont pu changer dans le Finder. */
  const search = useCallback(
    async (fresh = false) => {
      controllerRef.current?.abort();
      if (fresh) forgetFacts();
      const controller = new AbortController();
      controllerRef.current = controller;
      searchedRef.current = { compared: comparedRef.current, ignored: ignoredRef.current };
      setPhase('searching');
      setProgress({ done: 0, total: 0 });
      // Regroupés ici, puis montrés de temps en temps : la page reste fluide avec des milliers de groupes.
      const groups: DuplicateGroup[] = [];
      const facts = new Map<string, CopyFacts>();
      let last = 0;
      let latest = { done: 0, total: 0 };
      const show = (force: boolean) => {
        if (controllerRef.current !== controller || (!force && Date.now() - last < REFRESH_MS)) return;
        last = Date.now();
        setProgress(latest);
        setFound({ groups: [...groups].sort(byWastedBytes), facts: new Map(facts) });
        reportActivity(ACTIVITY, {
          kind: 'search',
          title: 'Recherche des doublons',
          unit: ['fichier', 'fichiers'],
          ...latest,
          note: latest.total === 0 ? 'Préparation…' : undefined,
          facts: [['Groupes de copies', formatNumber(groups.length, 0)]],
          stop,
        });
      };
      try {
        await searchDuplicates(comparedRef.current, {
          signal: controller.signal,
          onProgress: (done, total) => {
            latest = { done, total };
            show(false);
          },
          onFound: (more, moreFacts) => {
            groups.push(...more);
            for (const [id, fact] of moreFacts) facts.set(id, fact);
          },
        });
      } catch (error) {
        if (!controller.signal.aborted) console.error('Recherche des doublons interrompue', error);
      }
      if (controllerRef.current !== controller) return;
      show(true);
      endActivity(ACTIVITY, 'finished');
      controllerRef.current = null;
      setPhase(latest.done < latest.total ? 'stopped' : 'done');
    },
    [stop],
  );

  /**
   * Page ouverte, ou dossiers exclus changés : relance la recherche si c'est utile. Les fichiers déjà
   * comparés ne sont pas relus. Une recherche arrêtée par l'utilisateur le reste.
   */
  const ensure = useCallback(() => {
    const last = searchedRef.current;
    const current = phaseRef.current;
    const outdated = current === 'idle' || (current === 'done' && last?.compared !== comparedRef.current) || (current === 'searching' && last?.ignored !== ignoredRef.current);
    if (outdated) void search();
  }, [search]);

  return useMemo(() => ({ found, compared, progress, phase, search, ensure, stop }), [found, compared, progress, phase, search, ensure, stop]);
}

export type DuplicateSearchState = ReturnType<typeof useDuplicateSearch>;
