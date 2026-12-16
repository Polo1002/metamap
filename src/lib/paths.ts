/** Vrai si `path` est `dir` lui-même ou se trouve dans `dir`. */
export function isUnder(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}/`);
}

export function dirname(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function rootOf(path: string): string {
  const index = path.indexOf('/');
  return index === -1 ? path : path.slice(0, index);
}

export function isExcluded(path: string, excluded: readonly string[]): boolean {
  return excluded.some((dir) => isUnder(path, dir));
}
