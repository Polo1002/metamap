import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

const PREFIX = 'metamap_';

/** Lit une valeur enregistrée ; renvoie `fallback` si elle est absente, illisible ou refusée par `validate`. */
export function readStored<T>(key: string, fallback: T, validate?: (value: unknown) => T | undefined): T {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!validate) return parsed as T;
    return validate(parsed) ?? fallback;
  } catch {
    return fallback;
  }
}

/** Écrit une valeur ; une erreur (quota dépassé, navigation privée) n'interrompt jamais l'application. */
export function writeStored(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.warn(`Impossible d'enregistrer « ${key} »`, error);
    return false;
  }
}

export function removeStored(key: string) {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    // Rien à faire.
  }
}

/** État React enregistré automatiquement dans le stockage local du navigateur. */
export function usePersistentState<T>(key: string, initial: () => T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(initial);

  useEffect(() => {
    writeStored(key, value);
  }, [key, value]);

  return [value, setValue];
}

export const isStringArray = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? value : undefined;
