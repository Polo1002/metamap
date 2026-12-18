import { useEffect, useSyncExternalStore } from 'react';
import type { MediaItem } from '../types';
import { preparationList, preparationOrder } from '../lib/thumbnailPlan';
import { prepareInBackground } from '../lib/thumbnails';
import { isDesktopApp, onThumbnailPreparation, prepareThumbnails, type PreparationStatus } from '../platform/desktop';

/**
 * Vignettes préparées à l'avance : d'abord celles de la vue affichée, dans son ordre, puis toute
 * la bibliothèque de la plus récente à la plus ancienne.
 * - Application Mac : par macOS, en arrière-plan et sur secteur (thumbnails.rs).
 * - Version web : dans le navigateur quand la page est calme, et gardées pour les visites suivantes.
 */

/** Attente après le dernier changement (import, changement de vue) avant d'envoyer la liste. */
const PREPARE_DELAY_MS = 1500;

let status: PreparationStatus | null = null;
const listeners = new Set<() => void>();
let listening = false;

function setStatus(next: PreparationStatus) {
  status = next;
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
export function usePreparationStatus(): PreparationStatus | null {
  return useSyncExternalStore(subscribe, () => status);
}

/** `paused` : pendant un import, la préparation attend qu'il soit fini. */
export function useThumbnailPreparation(library: readonly MediaItem[], first: readonly MediaItem[], paused: boolean) {
  useEffect(() => {
    if (paused) return;
    if (!isDesktopApp) {
      const timer = setTimeout(() => prepareInBackground(preparationOrder(library, first)), PREPARE_DELAY_MS);
      return () => clearTimeout(timer);
    }
    // Abonné dès le départ : l'état arrive même si les Réglages ne sont pas ouverts.
    const unsubscribe = subscribe(() => undefined);
    const timer = setTimeout(() => {
      prepareThumbnails(preparationList(library, first)).then(setStatus, () => undefined);
    }, PREPARE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [library, first, paused]);
}
