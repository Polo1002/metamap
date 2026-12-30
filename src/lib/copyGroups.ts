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

/** Fichiers d'informations d'un dossier, par photo qu'ils décrivent (`familyOf`), d'après tous ses noms. */
export function companionsIn(names: readonly string[]): Map<string, string[]> {
  const media = new Set(names.filter(isPhotoOrVideo).map(familyOf));
  const found = new Map<string, string[]>();
  for (const name of names) {
    if (isPhotoOrVideo(name) || !isCompanion(name, media)) continue;
    const family = companionFamily(name, media);
    if (family !== null) found.set(family, [...(found.get(family) ?? []), name]);
  }
  return found;
}

/** `namesIn` : noms de tous les fichiers d'un dossier. */
export function planCopy(paths: readonly string[], namesIn: ReadonlyMap<string, readonly string[]>): CopyPlan {
  const groups = new Map<string, string[]>();
  for (const path of new Set(paths)) {
    const [dir, family] = [dirname(path), familyOf(basename(path))];
    const key = `${dir}\n${family}`;
    groups.set(key, [...(groups.get(key) ?? []), path]);
  }
  const companions = new Set<string>();
  for (const dir of new Set(paths.map(dirname))) {
    for (const [family, names] of companionsIn(namesIn.get(dir) ?? [])) {
      const group = groups.get(`${dir}\n${family}`);
      if (!group) continue;
      for (const name of names) {
        group.push(`${dir}/${name}`);
        companions.add(`${dir}/${name}`);
      }
    }
  }
  return { groups: [...groups.values()], companions };
}
