import { useEffect, useSyncExternalStore } from 'react';
import type { MediaItem } from '../types';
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

function setStatus(next: PreparationStatus) {
  const { done, total, paused, running } = next.analysis;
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

/** `paused` : pendant un import, la préparation attend qu'il soit fini. `analyse` : analyser aussi les photos. */
export function useThumbnailPreparation(library: readonly MediaItem[], first: readonly MediaItem[], paused: boolean, analyse: boolean) {
  useEffect(() => {
    if (paused) return;
    if (!isDesktopApp) {
      const timer = setTimeout(() => prepareInBackground(preparationOrder(library, first)), PREPARE_DELAY_MS);
      return () => clearTimeout(timer);
    }
    // Abonné dès le départ : l'état arrive même si les Réglages ne sont pas ouverts.
    const unsubscribe = subscribe(() => undefined);
    const timer = setTimeout(() => {
      prepareThumbnails(preparationList(library, first), analyse).then(setStatus, () => undefined);
    }, PREPARE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [library, first, paused, analyse]);
}
