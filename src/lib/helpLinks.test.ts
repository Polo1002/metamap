import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HELP_LINKS } from './helpLinks';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf-8');

/** Reprend la comparaison du plugin opener : motif glob où `*` couvre aussi « / » et « ? ». */
const globMatches = (pattern: string, url: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(url);

describe('liens d’aide', () => {
  it('sont tous en https', () => {
    for (const link of HELP_LINKS) expect(link.url).toMatch(/^https:\/\//);
  });

  it('figurent aussi dans le menu Aide de l’application Mac', () => {
    const menu = read('../../src-tauri/src/menu.rs');
    for (const link of HELP_LINKS) expect(menu).toContain(`"${link.url}"`);
  });

  it('sont permis par les droits de l’application Mac', () => {
    const capabilities = JSON.parse(read('../../src-tauri/capabilities/default.json')) as {
      permissions: Array<string | { identifier: string; allow?: Array<{ url: string }> }>;
    };
    const openUrl = capabilities.permissions.find((entry) => typeof entry !== 'string' && entry.identifier === 'opener:allow-open-url');
    const patterns = typeof openUrl === 'object' ? (openUrl.allow ?? []).map((entry) => entry.url) : [];
    for (const link of HELP_LINKS) expect(patterns.some((pattern) => globMatches(pattern, link.url))).toBe(true);
  });
});
