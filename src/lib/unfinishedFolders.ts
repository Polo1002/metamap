/**
 * Application Mac : dossiers dont la première lecture n'est pas finie. Si l'application est quittée
 * entre-temps, la lecture reprend au lancement suivant. Gardés à part de la bibliothèque : ils n'ont
 * rien à faire dans une sauvegarde ou un export.
 */
const KEY = 'metamap-unfinished';

export function unfinishedFolders(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((path): path is string => typeof path === 'string') : [];
  } catch {
    return [];
  }
}

function save(paths: string[]) {
  try {
    if (paths.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(paths));
  } catch {
    // Stockage inaccessible : la lecture ne reprendra pas d'elle-même, sans autre conséquence.
  }
}

export const rememberUnfinished = (path: string) => save([...unfinishedFolders().filter((known) => known !== path), path]);
export const forgetUnfinished = (path: string) => save(unfinishedFolders().filter((known) => known !== path));
