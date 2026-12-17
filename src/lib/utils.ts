import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function createId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class TimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} : délai de ${ms} ms dépassé`);
    this.name = 'TimeoutError';
  }
}

/** Rejette la promesse si elle ne se termine pas à temps, pour qu'un fichier défectueux ne bloque jamais l'import. */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(label, ms)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Limite le nombre de tâches asynchrones exécutées en même temps. */
export function createLimiter(concurrency: number) {
  let active = 0;
  const waiting: Array<() => void> = [];

  const next = () => {
    if (active >= concurrency) return;
    const start = waiting.shift();
    if (start) start();
  };

  return function run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        active += 1;
        task()
          .then(resolve, reject)
          .finally(() => {
            active -= 1;
            next();
          });
      };
      waiting.push(start);
      next();
    });
  };
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Révoquer immédiatement annule parfois le téléchargement (Firefox) : on laisse le temps au navigateur.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function downloadFiles(files: Array<{ file: { blob: () => Promise<Blob> }; name: string }>) {
  for (const [index, entry] of files.entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, 300));
    downloadBlob(await entry.file.blob(), entry.name);
  }
}

const NON_TEXT_INPUTS = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file', 'image']);

/** L'élément reçoit-il du texte tapé ? Un curseur ou une case à cocher, non : les raccourcis restent actifs. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(target.type);
}
