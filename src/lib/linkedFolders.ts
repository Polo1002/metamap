import { basename, dirname, isUnder } from './paths';

/** Application Mac : dossier du disque mémorisé et rouvert à chaque lancement. */
export interface LinkedFolder {
  /** Chemin absolu réel. */
  path: string;
  /** Nom du dossier dans la bibliothèque (unique). */
  label: string;
}

export function validateFolders(value: unknown): LinkedFolder[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter(
    (folder): folder is LinkedFolder => typeof folder === 'object' && folder !== null && typeof folder.path === 'string' && typeof folder.label === 'string',
  );
}

/**
 * Ouvrir un dossier le réaffiche s'il était masqué (lui ou un dossier parent), mais les sous-dossiers
 * masqués à l'intérieur le restent : c'est un choix de l'utilisateur, conservé d'une session à l'autre.
 */
export const hidesDir = (excludedDir: string, dir: string) => isUnder(dir, excludedDir);

/** Remplace le début d'un identifiant (dossier renommé dans la bibliothèque). */
export function renamePrefix(id: string, from: string, to: string): string {
  return isUnder(id, from) ? to + id.slice(from.length) : id;
}

/** Nom unique dans la bibliothèque : « Photos », sinon « Photos (Disque) », sinon « Photos (Disque) 2 »… */
export function uniqueLabel(name: string, path: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const parent = basename(dirname(path)) || 'disque';
  const base = `${name} (${parent})`;
  let label = base;
  for (let index = 2; taken.has(label); index++) label = `${base} ${index}`;
  return label;
}
