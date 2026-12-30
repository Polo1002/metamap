import { useEffect, useMemo, useState } from 'react';
import { loadDictionary } from '../lib/contentDictionary';
import type { ContentMatches } from '../lib/library';
import { parseQuery, type Need } from '../lib/searchQuery';
import { isDesktopApp, searchAnalysis } from '../platform/desktop';
import { useAnalysisVersion } from './useThumbnailPreparation';

export interface SearchRequest {
  /** Recherche à laquelle correspondent les demandes et les réponses. */
  query: string;
  needs: Need[];
  found: ContentMatches;
}

const NOTHING: ContentMatches = new Map();
const byInformation = (query: string): SearchRequest => ({ query, needs: parseQuery(query, null), found: NOTHING });

async function askAnalysis(query: string): Promise<SearchRequest> {
  try {
    const needs = parseQuery(query, await loadDictionary());
    const answers = await searchAnalysis(needs.map(({ labels, text, whole, codes }) => ({ labels, text, whole, codes })));
    return { query, needs, found: new Map(needs.map((need, index) => [need.key, new Set(answers[index])])) };
  } catch (error) {
    // Sans l'analyse, on cherche au moins dans les informations des fichiers.
    console.warn(error);
    return byInformation(query);
  }
}

/**
 * Recherche comprise et, dans l'application Mac, complétée par ce que l'analyse a vu et lu dans les
 * photos. Pendant la frappe, la réponse précédente reste affichée le temps d'avoir la suivante.
 */
export function useContentSearch(query: string): SearchRequest {
  const version = useAnalysisVersion();
  const [answer, setAnswer] = useState<SearchRequest | null>(null);
  const plain = useMemo(() => byInformation(query), [query]);
  const asks = isDesktopApp && plain.needs.length > 0;

  useEffect(() => {
    if (!asks) return;
    let cancelled = false;
    void askAnalysis(query).then((next) => {
      if (!cancelled) setAnswer(next);
    });
    return () => {
      cancelled = true;
    };
  }, [asks, query, version]);

  if (!asks || !answer) return plain;
  return query.startsWith(answer.query) || answer.query.startsWith(query) ? answer : plain;
}
