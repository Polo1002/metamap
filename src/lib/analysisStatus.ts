import type { AnalysisStatus } from '../platform/desktop';
import { formatRemaining } from './readingPace';

/**
 * Analyse des photos (application Mac) : ce que les Réglages en disent, et les boutons proposés.
 */

export interface AnalysisView {
  hint: string;
  /** Pourcentage de la barre d'avancement ; null quand il n'y a rien à montrer. */
  percent: number | null;
  /** « Analyser maintenant » : seulement quand la batterie la fait attendre. */
  canForce: boolean;
}

const files = (count: number) => count.toLocaleString('fr-FR');

/**
 * `enabled` : le réglage ; `remaining` : secondes restantes, si le rythme est connu.
 * L'état envoyé par macOS suit le réglage avec un peu de retard : c'est le réglage qui fait foi.
 */
export function describeAnalysis(status: AnalysisStatus | null, enabled: boolean, remaining?: number): AnalysisView {
  if (!status || status.total === 0) {
    return { hint: enabled ? 'Commence quand des photos sont ouvertes.' : 'En pause.', percent: null, canForce: false };
  }
  const { done, total, paused, running } = status;
  if (done >= total) return { hint: 'Toutes les photos et vidéos de la bibliothèque sont analysées.', percent: null, canForce: false };

  const waitsForPower = enabled && running && (paused === 'batterie' || paused === "économie d'énergie");
  const ready = `${files(done)} sur ${files(total)} photos et vidéos analysées.`;
  let next: string;
  if (!enabled) next = 'En pause.';
  else if (paused === 'arrêtée') next = 'Reprise dans un instant…';
  else if (paused === 'enregistrement impossible') next = 'Arrêtée : les résultats n’ont pas pu être enregistrés. Vérifiez la place libre sur le Mac.';
  else if (paused === 'indisponible') next = 'Arrêtée : les outils d’analyse de macOS ne répondent pas.';
  else if (!running) next = 'Les autres ne sont pas accessibles pour l’instant (disque débranché, fichier resté en ligne) : MetaMap réessaiera.';
  else if (paused === 'batterie') next = 'Reprendra quand le Mac sera branché.';
  else if (waitsForPower) next = 'Reprendra à la fin du mode économie d’énergie.';
  else next = remaining === undefined ? 'Continue en arrière-plan.' : `Continue en arrière-plan, encore ${formatRemaining(remaining)}.`;
  // Jamais 100 % tant qu'il en reste.
  return { hint: `${ready} ${next}`, percent: Math.min(99, Math.floor((done / total) * 100)), canForce: waitsForPower };
}
