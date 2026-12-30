import { useEffect, useSyncExternalStore } from 'react';
import type { AnalysisOptions, MediaItem } from '../types';
import { dropActivity, endActivity, reportActivity } from '../lib/activity';
import { formatCount, formatNumber } from '../lib/format';
import { createPace } from '../lib/readingPace';
import { preparationList, preparationOrder } from '../lib/thumbnailPlan';
import { prepareInBackground } from '../lib/thumbnails';
import { isDesktopApp, onThumbnailPreparation, prepareThumbnails, type PreparationStatus } from '../platform/desktop';

/**
 * Vignettes préparées à l'avance : d'abord celles de la vue affichée, dans son ordre, puis toute
 * la bibliothèque de la plus récente à la plus ancienne.
 * - Application Mac : par macOS, en arrière-plan et sur secteur (thumbnails.rs). Les photos sont
 *   analysées au passage (analysis.rs), sauf si l'analyse est en pause dans les Réglages.
 * - Version web : dans le navigateur quand la page est calme, et gardées pour les visites suivantes.
 */

/** Attente après le dernier changement (import, changement de vue) avant d'envoyer la liste. */
const PREPARE_DELAY_MS = 1500;

interface Progress extends PreparationStatus {
  /** Secondes restantes pour l'analyse, une fois son rythme connu. */
  remaining?: number;
}

let status: Progress | null = null;
let pace: { total: number; advance: ReturnType<typeof createPace> } | null = null;
/** Change quand de nouveaux résultats d'analyse valent une nouvelle recherche. */
let analysisVersion = 0;
let analysisStep = '';
/** Photos analysées entre deux mises à jour des recherches affichées. */
const SEARCH_AGAIN_EVERY = 250;
const listeners = new Set<() => void>();
let listening = false;

const WAITING: Record<string, string> = {
  batterie: 'Attend que le Mac soit branché.',
  "économie d'énergie": 'Attend la fin du mode économie d’énergie.',
  arrêtée: 'En pause.',
  'enregistrement impossible': 'Les résultats n’ont pas pu être enregistrés.',
  indisponible: 'Les outils d’analyse de macOS ne répondent pas.',
};

/** Panneau Activité : analyse et vignettes, tant qu'il en reste. */
function report({ done, total, paused, analysis }: PreparationStatus) {
  if (analysis.running && analysis.done < analysis.total && analysis.paused !== 'arrêtée') {
    const facts: Array<[string, string]> = [['En même temps', formatCount(analysis.workers, 'fichier')]];
    if (analysis.ahead > 0) facts.push(['Lus d’avance', formatCount(analysis.ahead, 'fichier')]);
    if (analysis.skipped > 0) facts.push(['Écartés (réglages)', formatNumber(analysis.skipped, 0)]);
    reportActivity('analyse', {
      kind: 'analysis',
      title: 'Analyse des photos',
      unit: ['fichier', 'fichiers'],
      done: analysis.done,
      total: analysis.total,
      state: analysis.paused ? 'paused' : 'running',
      note: analysis.paused ? WAITING[analysis.paused] : undefined,
      current: analysis.current ?? undefined,
      facts,
    });
  } else endActivity('analyse', analysis.done < analysis.total ? 'stopped' : 'finished');

  // En attente (batterie…), rien à en dire : les vignettes se font de toute façon à l'affichage.
  if (analysis.running && done < total && !paused) {
    reportActivity('vignettes', {
      kind: 'thumbnails',
      title: 'Préparation des vignettes',
      unit: ['vignette', 'vignettes'],
      done,
      total,
    });
  } else if (done >= total) endActivity('vignettes', 'finished');
  else dropActivity('vignettes');
}

function setStatus(next: PreparationStatus) {
  const { done, total, paused, running } = next.analysis;
  report(next);
  if (!running || paused !== null) pace = null;
  else if (pace?.total !== total) pace = { total, advance: createPace(total) };
  status = { ...next, remaining: pace?.advance(done, Date.now()) };
  const step = `${paused} ${running ? Math.floor(done / SEARCH_AGAIN_EVERY) : `fini ${done}`}`;
  if (step !== analysisStep) {
    analysisStep = step;
    analysisVersion++;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (isDesktopApp && !listening) {
    listening = true;
    onThumbnailPreparation(setStatus);
  }
  return () => listeners.delete(listener);
}

/** Où en est la préparation (Réglages) ; null tant qu'elle n'a pas commencé ou hors de l'application. */
export function usePreparationStatus(): Progress | null {
  return useSyncExternalStore(subscribe, () => status);
}

/** Numéro qui change quand les résultats de l'analyse ont assez changé pour chercher de nouveau. */
export function useAnalysisVersion(): number {
  return useSyncExternalStore(subscribe, () => analysisVersion);
}

/** Les résultats de l'analyse viennent de changer autrement qu'en avançant : tout ce qui en dépend les redemande. */
export function refreshAnalysis() {
  analysisVersion++;
  for (const listener of listeners) listener();
}

interface PreparationSettings {
  /** Analyser aussi les photos. */
  enabled: boolean;
  options: AnalysisOptions;
  /** Dossiers que l'analyse ne regarde pas, et dossiers racines à passer d'abord. */
  unanalysed: readonly string[];
  order: readonly string[];
}

/** `paused` : pendant un import, la préparation attend qu'il soit fini. */
export function useThumbnailPreparation(library: readonly MediaItem[], first: readonly MediaItem[], paused: boolean, { enabled, options, unanalysed, order }: PreparationSettings) {
  useEffect(() => {
    if (paused) return;
    if (!isDesktopApp) {
      const timer = setTimeout(() => prepareInBackground(preparationOrder(library, first)), PREPARE_DELAY_MS);
      return () => clearTimeout(timer);
    }
    // Abonné dès le départ : l'état arrive même si les Réglages ne sont pas ouverts.
    const unsubscribe = subscribe(() => undefined);
    const timer = setTimeout(() => {
      const { text, videos, onBattery, pace } = options;
      prepareThumbnails(preparationList(library, first, { videos, unanalysed, order }), { enabled, text, onBattery, pace }).then(setStatus, () => undefined);
    }, PREPARE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [library, first, paused, enabled, options, unanalysed, order]);
}
