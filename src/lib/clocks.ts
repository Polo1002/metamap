/** Dates de prise de vue et de fichier : écarter celles qu'une horloge jamais réglée a écrites. */

const DAY_MS = 86_400_000;
const pad = (value: number) => String(value).padStart(2, '0');

/** Jour local, « 2026-07-14 ». */
export const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/**
 * Premiers jours connus des horloges qui n'ont jamais été réglées (ou dont la pile est vide), et leur
 * veille : à l'ouest de Greenwich, minuit en heure universelle tombe la veille.
 */
const UNSET_CLOCKS = new Set(['1904-01-01', '1969-12-31', '1970-01-01', '1979-12-31', '1980-01-01', '2000-01-01', '2001-01-01']);

/** Vrai si une photo ou un fichier peut vraiment dater de ce moment. */
export function isPlausibleMoment(date: Date, now: Date): boolean {
  return Number.isFinite(date.getTime()) && date.getFullYear() >= 1900 && !UNSET_CLOCKS.has(dayKey(date)) && date.getTime() <= now.getTime() + DAY_MS;
}
