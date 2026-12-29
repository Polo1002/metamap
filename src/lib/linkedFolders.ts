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

/**
 * Place d'un dossier lu parmi les dossiers suivis :
 * - `owner` : le dossier suivi qui le contient (ou lui-même), dont il fait donc partie ;
 * - `absorbed` : ceux qu'il contient, qui deviennent ses sous-dossiers ;
 * - `separate` : ceux qui sont à l'intérieur mais qu'il ne lit pas, et qui restent suivis à part.
 * `covers` dit si lire un dossier lit aussi l'autre.
 */
export async function placeFolder(
  root: string,
  folders: readonly LinkedFolder[],
  covers: (root: string, path: string) => Promise<boolean>,
): Promise<{ owner?: LinkedFolder; absorbed: LinkedFolder[]; separate: LinkedFolder[] }> {
  let owner = folders.find((folder) => folder.path === root);
  for (const folder of folders) {
    if (owner) break;
    if (isUnder(root, folder.path) && (await covers(folder.path, root))) owner = folder;
  }
  const absorbed: LinkedFolder[] = [];
  const separate: LinkedFolder[] = [];
  for (const folder of folders) {
    if (folder.path === root || !isUnder(folder.path, root)) continue;
    if (!owner && (await covers(root, folder.path))) absorbed.push(folder);
    else separate.push(folder);
  }
  return { owner, absorbed, separate };
}

/** Chemin sur le disque d'un dossier de la bibliothèque, et inversement ; null s'il n'est pas suivi. */
export function pathOfDir(dir: string, folders: readonly LinkedFolder[]): string | null {
  const linked = folders.find((folder) => isUnder(dir, folder.label));
  return linked ? linked.path + dir.slice(linked.label.length) : null;
}

export function dirOfPath(path: string, folders: readonly LinkedFolder[]): string | null {
  // Un dossier suivi peut en contenir un autre, suivi à part : le plus proche est le bon.
  const [linked] = folders.filter((folder) => isUnder(path, folder.path)).sort((a, b) => b.path.length - a.path.length);
  return linked ? linked.label + path.slice(linked.path.length) : null;
}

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
