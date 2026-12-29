import { companionFamily, familyOf, isCompanion, isPhotoOrVideo } from './organize/fileNames';
import { basename, dirname } from './paths';

/**
 * Fichiers à copier ensemble. Une photo part avec les fichiers qui la décrivent dans son dossier
 * (retouches « .xmp » et « .aae », informations de Google Photos…) : sans eux, des informations
 * seraient perdues. Les fichiers d'un groupe gardent le même nom à l'arrivée.
 */
export interface CopyPlan {
  /** Chemins complets ; dans chaque groupe, les photos et vidéos choisies d'abord. */
  groups: string[][];
  /** Fichiers d'informations ajoutés à la demande. */
  companions: ReadonlySet<string>;
}

/** `namesIn` : noms de tous les fichiers d'un dossier. */
export function planCopy(paths: readonly string[], namesIn: ReadonlyMap<string, readonly string[]>): CopyPlan {
  const groups = new Map<string, string[]>();
  const families = new Map<string, Set<string>>();
  for (const path of new Set(paths)) {
    const [dir, family] = [dirname(path), familyOf(basename(path))];
    const key = `${dir}\n${family}`;
    groups.set(key, [...(groups.get(key) ?? []), path]);
    families.set(dir, (families.get(dir) ?? new Set()).add(family));
  }
  const companions = new Set<string>();
  for (const dir of families.keys()) {
    const names = namesIn.get(dir) ?? [];
    const media = new Set(names.filter(isPhotoOrVideo).map(familyOf));
    for (const name of names) {
      if (isPhotoOrVideo(name) || !isCompanion(name, media)) continue;
      const family = companionFamily(name, media);
      const group = family === null ? undefined : groups.get(`${dir}\n${family}`);
      if (!group) continue;
      group.push(`${dir}/${name}`);
      companions.add(`${dir}/${name}`);
    }
  }
  return { groups: [...groups.values()], companions };
}
