#!/usr/bin/env node
/**
 * Chronomètre la version web de MetaMap sur une bibliothèque d'essai (voir generate_library.py).
 *
 *   npm run build && npx vite preview --port 4173
 *   node scripts/bench/run-web.mjs <dossier> [chromium|webkit] [fichier-résultat.jsonl]
 *
 * Le navigateur (sans fenêtre) ouvre MetaMap avec `?bench`, choisit le dossier comme le ferait
 * « Choisir un dossier », puis le parcours de src/bench/scenario.ts mesure chaque geste.
 *
 * METAMAP_PROFILE=<dossier> : profil de navigateur gardé d'une fois sur l'autre. Une deuxième
 * mesure avec le même profil chronomètre une deuxième visite (métadonnées et vignettes gardées).
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, webkit } from 'playwright-core';

const [folder, browserName = 'chromium', output = `bench-web-${browserName}.jsonl`] = process.argv.slice(2);
if (!folder) {
  console.error('Usage : node scripts/bench/run-web.mjs <dossier> [chromium|webkit] [résultat.jsonl]');
  process.exit(1);
}
const url = process.env.METAMAP_URL ?? 'http://localhost:4173/?bench';

const browserType = { chromium, webkit }[browserName];
const pageOptions = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };
const profile = process.env.METAMAP_PROFILE;
const browser = profile
  ? await browserType.launchPersistentContext(resolve(profile), { headless: true, ...pageOptions })
  : await browserType.launch({ headless: true });
const page = profile ? (browser.pages()[0] ?? (await browser.newPage())) : await browser.newPage(pageOptions);
page.on('pageerror', (error) => console.error('Erreur dans la page :', error.message));

await page.goto(url);
await page.waitForFunction(() => window.__metamapBench !== undefined);
const input = page.locator('input[type=file][webkitdirectory]');
const started = Date.now();
await input.setInputFiles(resolve(folder));
console.log(`Dossier transmis au navigateur en ${((Date.now() - started) / 1000).toFixed(1)} s ; parcours en cours…`);

let last = 0;
for (;;) {
  const state = await page.evaluate(() => ({ done: window.__metamapBench?.done, entries: window.__metamapPerf?.length ?? 0 }));
  if (state.done) break;
  if (Date.now() - last > 30_000) {
    last = Date.now();
    const progress = await page.evaluate(() => document.querySelector('[role="progressbar"], [aria-live]')?.textContent?.trim() ?? '');
    console.log(`  ${Math.round((Date.now() - started) / 1000)} s — ${state.entries} mesures ${progress ? `— ${progress}` : ''}`);
  }
  await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
}

const entries = await page.evaluate(() => window.__metamapPerf);
writeFileSync(output, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
for (const entry of entries.filter((item) => item.name.startsWith('bench:') || ['scan', 'cache:read', 'index', 'import', 'cache:write', 'app:painted'].includes(item.name))) {
  if (entry.name === 'bench:summary') continue;
  console.log(JSON.stringify(entry));
}
console.log(`Résultats complets : ${output}`);
await browser.close();
