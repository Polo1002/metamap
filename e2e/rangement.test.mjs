// Essai de ce qui n'existe que dans l'application Mac (rangement en vrais dossiers, lecture qui reprend
// après un arrêt, suivi des fichiers déplacés, copie) : la page reçoit un faux Mac, avec un petit disque
// gardé en mémoire. Les vrais déplacements et les vraies copies, eux, sont vérifiés par les tests de
// src-tauri/src/organize.rs et copy.rs.
//
//   npm run build && npm run e2e
//
// Mêmes variables que parcours.test.mjs : E2E_BROWSER, E2E_CAPTURES.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const playwright = createRequire(import.meta.url)('playwright-core');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.E2E_PORT ?? 4181);
const BASE = process.env.E2E_BASE ?? '/';
const URL = `http://localhost:${PORT}${BASE}`;
const CAPTURES = process.env.E2E_CAPTURES;

const LYON = [45.764, 4.8357];
const PHONE = 'Téléphone/DCIM/100APPLE';

/** Disque d'essai : chemin, date de prise de vue (ou null) et lieu. */
const FILES = {
  ...Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`${PHONE}/IMG_000${index + 1}.JPG`, { date: `2026:07:14 10:0${index}:00`, place: LYON }])),
  [`${PHONE}/IMG_0001.AAE`]: {},
  [`${PHONE}/IMG_0050.JPG`]: { date: '2026:07:20 09:00:00', place: null },
  [`${PHONE}/sans date.jpg`]: { date: null },
  'Téléphone/DCIM/101APPLE/IMG_0002.JPG': { date: '2026:07:14 18:00:00', place: LYON },
  'Téléphone/Mariage de Zoé/IMG_0900.JPG': { date: '2025:06:07 15:00:00', place: LYON },
  'Archives/20190420_Bruges/IMG_0700.JPG': { date: '2019:04:20 15:00:00', place: null },
  'Archives/DCIM/IMG_0800.JPG': { date: '2021:07:10 15:00:00', place: null },
  'Archives/liste.txt': {},
  'Travail/Facture.pdf': {},
  'Travail/logo.jpg': { date: null },
};

/** Faux Mac : ce que l'interface demande à l'application, sur un disque gardé dans la page. */
function fakeMac({ files, root, delay = 0, dejaVus = 3, premier = root, choisi = '/Volumes/Clé USB' }) {
  const MEDIA = /\.(jpe?g|png|mp4|mov)$/i;
  const load = (key, fallback) => JSON.parse(localStorage.getItem(`faux-${key}`) ?? 'null') ?? fallback;
  const save = (key, value) => localStorage.setItem(`faux-${key}`, JSON.stringify(value));
  let disk = load('disque', files);
  // Le contenu d'un fichier, que son empreinte reconnaît, le suit quand il change de place.
  for (const [path, info] of Object.entries(disk)) info.contenu ??= path;
  let journal = load('journal', []);
  const values = load('bibliotheque', { favorites: JSON.stringify([`Photos/Téléphone/DCIM/100APPLE/IMG_0003.JPG`]) });
  window.fauxMac = {
    lus: 0,
    /** Vrai : l'application s'arrête juste après avoir déplacé les fichiers, sans répondre. */
    coupure: false,
    disque: () => Object.keys(disk).sort(),
    ajoute: (path, info = {}) => {
      disk[path] = { contenu: `${path} ${Date.now()}`, ...info };
      save('disque', disk);
    },
    fiche: (path) => disk[path],
    /** Dans le Finder, sans passer par MetaMap. */
    deplace: (from, to) => move([{ from, to }]),
    /** Vrai : le disque est débranché. */
    debranche: (value) => save('debranche', value),
    /** Copies demandées, et réponse à donner à la prochaine. */
    copies: [],
    /** Temps pour lire un fichier en entier, en millisecondes. */
    lenteur: 0,
    /** Demandes reçues pour l'analyse des photos. */
    analyse: [],
    /** Dernière liste envoyée, et ses réglages. */
    liste: null,
    oublies: [],
    /** Recherches reçues par l'analyse. */
    recherches: [],
    finitCopie: null,
    progression: (payload) => handlers.get(listeners.get('copy-progress'))?.({ event: 'copy-progress', id: 0, payload }),
    bibliotheque: values,
  };

  const handlers = new Map();
  const listeners = new Map();
  /** Lecture entière d'un fichier : lente (`empreinte`), et arrêtée par « Arrêter ». */
  let arrets = 0;
  const lent = async (count) => {
    const depart = arrets;
    for (let index = 0; index < count; index++) {
      await new Promise((resolve) => setTimeout(resolve, window.fauxMac.lenteur));
      if (arrets !== depart) return false;
    }
    return true;
  };
  const parent = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
  const move = (steps) => {
    for (const { from, to } of steps) {
      if (disk[to] || !disk[from]) throw new Error(`déplacement refusé : ${from} > ${to}`);
      disk[to] = disk[from];
      delete disk[from];
    }
    save('disque', disk);
  };
  const listing = (base) => {
    const folders = new Map([['', { rel: '', files: [], folders: [], complete: true }]]);
    const ensure = (rel) => {
      if (!folders.has(rel)) {
        folders.set(rel, { rel, files: [], folders: [], complete: true });
        ensure(parent(rel)).folders.push(rel.split('/').pop());
      }
      return folders.get(rel);
    };
    for (const path of Object.keys(disk)) {
      if (base && !path.startsWith(`${base}/`)) continue;
      const rel = base ? path.slice(base.length + 1) : path;
      ensure(parent(rel)).files.push(rel.split('/').pop());
    }
    return { folders: [...folders.values()], beside: [] };
  };

  const commands = {
    library_load: () => ({ values, report: { found: true, recoveredFrom: null, damagedCopy: null } }),
    library_set: ({ key, json }) => {
      values[key] = json;
      save('bibliotheque', values);
    },
    library_set_many: ({ values: many }) => {
      Object.assign(values, many);
      save('bibliotheque', values);
    },
    launch_paths: () => (values.folders && JSON.parse(values.folders).length > 0 ? [] : [premier]),
    scan_folder: ({ path }) => load('debranche', false) ? Promise.reject('missing') : ({
      root: path,
      name: path.split('/').pop(),
      device: 1,
      files: Object.keys(disk)
        .filter((rel) => MEDIA.test(rel) && `${root}/${rel}`.startsWith(`${path}/`))
        .sort()
        .map((rel) => ({ rel: `${root}/${rel}`.slice(path.length + 1), size: disk[rel].taille ?? 1000, modified: disk[rel].modifie ?? 1_700_000_000_000 })),
      unreadable: [],
    }),
    folder_covers: ({ root: base, path }) => path.startsWith(base),
    folder_present: () => true,
    read_media_info: async ({ paths }) => {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      window.fauxMac.lus += paths.length;
      return paths.map((path) => {
        const { date, place } = disk[path.slice(root.length + 1)];
        return { width: 640, height: 480, date: date ?? undefined, lat: place?.[0], lon: place?.[1], metadataCount: 3 };
      });
    },
    list_folder_names: ({ root: path }) => listing(path.slice(root.length + 1)),
    organize_files: ({ root: path, label, groups }) => {
      const base = path === root ? '' : `${path.slice(root.length + 1)}/`;
      const moved = groups.flat().map(({ from, to }) => ({ from, to }));
      move(moved.map(({ from, to }) => ({ from: base + from, to: base + to })));
      journal = [{ id: String(Date.now()), date: Date.now(), root: path, label, files: moved.length, finished: true, followed: false, base, moved }, ...journal];
      save('journal', journal);
      if (window.fauxMac.coupure) return new Promise(() => undefined);
      return { id: journal[0].id, moved, problems: [], stopped: null };
    },
    organize_history: () => journal,
    pending_moves: () => ({ ready: journal.filter((entry) => !entry.followed).map(({ id, root: path, label, moved }) => ({ id, root: path, label, moved })), waiting: 0 }),
    settle_organize: ({ id }) => {
      journal = journal.map((entry) => (entry.id === id ? { ...entry, followed: true } : entry));
      save('journal', journal);
    },
    undo_organize: ({ id }) => {
      const entry = journal.find((candidate) => candidate.id === id);
      const moved = entry.moved.map(({ from, to }) => ({ from: to, to: from }));
      move(moved.map(({ from, to }) => ({ from: entry.base + from, to: entry.base + to })));
      journal = journal.filter((candidate) => candidate !== entry);
      save('journal', journal);
      return { id: null, moved, problems: [], stopped: null };
    },
    // Analyse des photos : trois déjà vues, puis la batterie la fait attendre.
    prepare_thumbnails: ({ items, options }) => {
      window.fauxMac.analyse.push(options.enabled ? 'demandée' : 'sans analyse');
      window.fauxMac.liste = { items: items.map(([path, , , , analyse]) => [path.slice(root.length + 1), analyse]), options };
      const total = items.filter(([, , , , analyse]) => analyse).length;
      const done = Math.min(dejaVus, total);
      const analysis = { done, total, paused: options.enabled ? (options.onBattery ? null : 'batterie') : 'arrêtée', running: total > done, skipped: items.length - total, current: total > done ? items.at(-1)[0].split('/').pop() : null, workers: 2, ahead: 4 };
      return { done: 0, total: items.length, paused: options.onBattery ? null : 'batterie', analysis };
    },
    // Netteté (`nettete`), papiers (`papier`) et fichiers illisibles (`illisible`).
    files_to_sort: () => {
      const seen = Object.entries(disk).map(([path, info]) => ({ info, file: { path: `${root}/${path}`, size: info.taille ?? 1000, modified: info.modifie ?? 1_700_000_000_000, sharpness: info.nettete ?? 50 } }));
      return {
        blurry: seen.filter(({ info }) => info.nettete !== undefined).map(({ file }) => file).sort((a, b) => a.sharpness - b.sharpness),
        unreadable: seen.filter(({ info }) => info.illisible).map(({ file }) => file),
        documents: seen.filter(({ info }) => info.papier).map(({ file }) => file),
      };
    },
    retry_unreadable: () => {
      for (const info of Object.values(disk)) delete info.illisible;
      return 1;
    },
    forget_analysed: ({ folders }) => {
      window.fauxMac.oublies.push(...folders.map((path) => path.slice(root.length + 1)));
      return 1;
    },
    // Fausse analyse : chaque fichier peut dire ce qu'il montre (`vu`), le texte lu (`lu`) et ses codes.
    search_analysis: ({ queries }) => {
      const fold = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      window.fauxMac.recherches.push(queries);
      return queries.map((query) =>
        Object.entries(disk)
          .filter(([, { vu = [], lu = '', codes = [] }]) => query.labels?.some((label) => vu.includes(label)) || (query.text && ` ${fold(lu)} `.includes(` ${fold(query.text)}${query.whole ? ' ' : ''}`)) || (query.codes && codes.length > 0))
          .map(([path]) => `${root}/${path}`),
      );
    },
    photo_analysis: ({ path }) => {
      const { vu = [], lu = '', codes = [] } = disk[path.slice(root.length + 1)] ?? {};
      return { labels: vu, text: lu, codes };
    },
    analyse_now: () => void window.fauxMac.analyse.push('maintenant'),
    pause_analysis: () => void window.fauxMac.analyse.push('pause'),
    clear_analysis: () => void window.fauxMac.analyse.push('effacée'),
    analysis_info: () => (window.fauxMac.analyse.includes('effacée') ? { count: 0, unreadable: 0, bytes: 0 } : { count: 3, unreadable: 1, bytes: 2.5 * 1024 * 1024 }),
    stop_duplicates: () => void arrets++,
    identify_files: async ({ paths, stoppable }) => {
      if (window.fauxMac.lenteur && !(await lent(paths.length)) && stoppable) throw new Error('recherche arrêtée');
      return paths.map((path) => disk[path.slice(root.length + 1)]?.contenu ?? null);
    },
    describe_copies: ({ paths }) => paths.map((path) => {
      const { modifie = 1_700_000_000_000, etiquettes = {} } = disk[path.slice(root.length + 1)];
      const date = { seconds: modifie / 1000, nanos: 0 };
      return { created: date, modified: date, marks: etiquettes };
    }),
    // Seul le fichier gardé change ; un groupe dont une copie est abîmée est refusé.
    unite_copies: async ({ groups }) => {
      if (window.fauxMac.lenteur && !(await lent(groups.length))) return groups.map(({ keep }) => ({ problem: 'stopped', message: null, modified: keep.modified }));
      return groups.map(({ keep, others, modified, marks, unmark = [] }) => {
      const file = disk[keep.path.slice(root.length + 1)];
      const all = [keep, ...others].map(({ path }) => disk[path.slice(root.length + 1)]);
      if (all.some((copy) => copy.abime)) return { problem: 'different', message: 'abîmé', modified: keep.modified };
      if (modified) file.modifie = modified.seconds * 1000;
      file.etiquettes = { ...file.etiquettes };
      for (const { from, name } of marks) file.etiquettes[name] = disk[from.slice(root.length + 1)].etiquettes[name];
      for (const name of unmark) delete file.etiquettes[name];
      save('disque', disk);
      return { problem: null, message: null, modified: file.modifie ?? keep.modified };
      });
    },
    folder_gone: () => false,
    folder_names: ({ paths }) => paths.map((path) => Object.keys(disk).filter((rel) => `${root}/${parent(rel)}` === path).map((rel) => rel.split('/').pop())),
    'plugin:event|listen': ({ event, handler }) => {
      listeners.set(event, handler);
      return handler;
    },
    'plugin:dialog|open': () => choisi,
    copy_files: ({ groups, destination }) => {
      window.fauxMac.copies.push({ groups: groups.map((group) => group.map((path) => path.slice(root.length + 1))), destination });
      return new Promise((resolve) => {
        window.fauxMac.finitCopie = (report) =>
          resolve({ copied: groups.flat(), already: [], otherDates: [], incomplete: [], problems: [], stopped: null, needed: 0, available: 0, ...report });
      });
    },
    cancel_copy: () => window.fauxMac.finitCopie({ copied: [], stopped: 'cancelled' }),
  };

  let next = 1;
  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
    transformCallback: (callback) => {
      handlers.set(next, callback);
      return next++;
    },
    unregisterCallback: () => undefined,
    convertFileSrc: (path) => `/faux-disque/${encodeURIComponent(path)}`,
    invoke: async (command, args) => structuredClone((await commands[command]?.(args)) ?? null),
  };
}

let server;
let browser;
let page;
const pageErrors = [];

async function capture(name) {
  if (!CAPTURES) return;
  mkdirSync(CAPTURES, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(CAPTURES, `${name}.png`) });
}

before(async () => {
  assert.ok(existsSync(join(ROOT, 'dist/index.html')), 'Compilez d’abord la version web : npm run build');
  server = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(PORT), '--strictPort', '--base', BASE], { cwd: ROOT, stdio: 'ignore' });
  for (let attempt = 0; ; attempt++) {
    if (await fetch(URL).then((response) => response.ok, () => false)) break;
    assert.ok(attempt < 100, `Le serveur ne répond pas sur ${URL}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  browser = await playwright[process.env.E2E_BROWSER ?? 'chromium'].launch({ headless: true });
});

/** Page neuve, avec son propre faux Mac. */
async function openMac(options) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'fr-FR', timezoneId: 'Europe/Paris', colorScheme: process.env.E2E_SOMBRE ? 'dark' : 'light' });
  await context.addInitScript(fakeMac, { root: '/Users/essai/Photos', ...options });
  // Vignettes : une image unie, dont la couleur dépend du nom.
  await context.route('**/faux-disque/**', (route) => {
    const hue = [...route.request().url()].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);
    return route.fulfill({
      contentType: 'image/svg+xml',
      headers: { 'X-Width': '640', 'X-Height': '480' },
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="hsl(${hue} 45% 55%)"/></svg>`,
    });
  });
  context.setDefaultTimeout(12_000);
  page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(URL);
}

after(async () => {
  await browser?.close();
  server?.kill();
});

const openFolders = () => page.locator('aside[aria-label="Navigation"] button', { hasText: 'Dossiers' }).click();
/** Onglet Ménage, puis l'une de ses cartes. */
async function openCleanup(card) {
  await page.locator('aside[aria-label="Navigation"] button', { hasText: 'Ménage' }).click();
  if (card) await page.locator('main button', { hasText: card }).first().click();
}
const disk = () => page.evaluate(() => window.fauxMac.disque());
const favorites = () => page.evaluate(() => JSON.parse(window.fauxMac.bibliotheque.favorites));
const START = Object.keys(FILES).sort();

test('rangement en vrais dossiers', async (t) => {
  await t.test('refuse un dossier mélangé et propose ceux réservés aux photos', async () => {
    await openMac({ files: FILES });
    await page.waitForFunction(() => document.querySelectorAll('[data-id]').length > 0);
    await openFolders();
    await page.getByRole('button', { name: 'Ranger…' }).first().click();
    await page.getByRole('heading', { name: 'Ce dossier n’est pas réservé aux photos' }).waitFor();
    await page.getByText('« Travail » contient 1 autre fichier, par exemple « Facture.pdf ».').waitFor();
    await page.getByRole('heading', { name: '1 dossier à ranger à l’intérieur' }).waitFor();
    await page.getByRole('heading', { name: '1 dossier que vous avez nommé' }).waitFor();
    await page.getByText('1 dossier porte déjà une date et un nom, par exemple « 20190420_Bruges »').waitFor();
    await capture('10-rangement-refuse');
    await page.getByRole('listitem').filter({ hasText: 'Téléphone' }).getByRole('button', { name: 'Ranger…' }).click();
  });

  await t.test('montre le plan avant de déplacer quoi que ce soit', async () => {
    await page.getByRole('heading', { name: 'Ranger « Téléphone »' }).waitFor();
    const lyon = page.getByRole('textbox', { name: 'Nom du dossier 2026-07-14' });
    await lyon.waitFor();
    assert.equal(await lyon.inputValue(), 'Lyon');
    await page.getByText('10 fichiers dans 2 dossiers').waitFor();
    await page.getByText('Mariage de Zoé').waitFor();
    await page.getByText('1 fichier sans date sûre').waitFor();
    await page.getByText('1 fichier dont le nom est déjà pris').waitFor();
    await capture('11-rangement-apercu');
    await lyon.fill('Fête nationale / Lyon');
    await lyon.press('Enter');
    assert.equal(await lyon.inputValue(), 'Fête nationale Lyon');
    assert.deepEqual(await disk(), START);
  });

  await t.test('range, et les favoris suivent les fichiers sans relecture', async () => {
    const read = await page.evaluate(() => window.fauxMac.lus);
    await page.getByRole('button', { name: 'Ranger…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Ranger 10 fichiers ?' });
    await capture('12-rangement-confirmer');
    await dialog.getByRole('button', { name: 'Ranger' }).click();
    await page.getByText('10 fichiers rangés dans « Téléphone »').waitFor();
    const day = 'Téléphone/2026/2026-07/2026-07-14 Fête nationale Lyon';
    const files = await disk();
    assert.equal(files.length, START.length);
    for (const name of ['IMG_0001.JPG', 'IMG_0001.AAE', 'IMG_0008.JPG']) assert.ok(files.includes(`${day}/${name}`), name);
    assert.ok(files.includes('Téléphone/2026/2026-07/IMG_0050.JPG'));
    assert.ok(files.includes('Téléphone/Mariage de Zoé/IMG_0900.JPG'));
    await page.waitForFunction((id) => JSON.parse(window.fauxMac.bibliotheque.favorites)[0] === id, `Photos/${day}/IMG_0003.JPG`);
    assert.equal(await page.evaluate(() => window.fauxMac.lus), read);
    await page.getByRole('heading', { name: 'Rangements faits' }).waitFor();
    await capture('13-rangement-fait');
  });

  await t.test('remet tout en place après un redémarrage', async () => {
    await page.waitForTimeout(600);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('[data-id]').length > 0);
    assert.equal(await page.evaluate(() => window.fauxMac.lus), 0, 'les informations déjà lues ont suivi les fichiers');
    await openFolders();
    await page.getByRole('button', { name: 'Remettre en place' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remettre en place' }).click();
    await page.getByText('10 fichiers remis en place dans « Téléphone »').waitFor();
    assert.deepEqual(await disk(), START);
    assert.deepEqual(await favorites(), [`Photos/${PHONE}/IMG_0003.JPG`]);
    assert.equal(await page.getByRole('heading', { name: 'Rangements faits' }).count(), 0);
  });

  await t.test('refait l’aperçu si le dossier a changé avant l’accord', async () => {
    await page.getByRole('button', { name: 'Ranger…' }).first().click();
    await page.getByRole('listitem').filter({ hasText: 'Téléphone' }).getByRole('button', { name: 'Ranger…' }).click();
    await page.getByText('10 fichiers dans 2 dossiers').waitFor();
    // La vidéo d'une Live Photo arrive après sa photo.
    await page.evaluate((path) => window.fauxMac.ajoute(path), `${PHONE}/IMG_0002.MOV`);
    await page.getByRole('button', { name: 'Ranger…' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Ranger' }).click();
    await page.getByText('rien n’a été déplacé, et l’aperçu est à jour').waitFor();
    await page.getByText('11 fichiers dans 2 dossiers').waitFor();
    assert.deepEqual(await disk(), [...START, `${PHONE}/IMG_0002.MOV`].sort());
    await capture('14-rangement-dossier-change');
  });

  await t.test('les favoris suivent même si l’application s’arrête juste après', async () => {
    await page.evaluate(() => (window.fauxMac.coupure = true));
    await page.getByRole('button', { name: 'Ranger…' }).click();
    await page.getByRole('dialog', { name: 'Ranger 11 fichiers ?' }).getByRole('button', { name: 'Ranger' }).click();
    const day = 'Téléphone/2026/2026-07/2026-07-14 Lyon';
    await page.waitForFunction((path) => window.fauxMac.disque().includes(path), `${day}/IMG_0002.MOV`);
    assert.deepEqual(await favorites(), [`Photos/${PHONE}/IMG_0003.JPG`]);
    await page.reload();
    await page.waitForFunction((id) => JSON.parse(window.fauxMac.bibliotheque.favorites)[0] === id, `Photos/${day}/IMG_0003.JPG`);
    await page.waitForFunction((id) => document.querySelector(`[data-id="${id}"]`), `Photos/${day}/IMG_0003.JPG`);
    // Seule la vidéo ajoutée n'avait jamais été lue.
    assert.equal(await page.evaluate(() => window.fauxMac.lus), 1);
  });

  await t.test('une photo ajoutée rejoint le dossier de sa journée', async () => {
    const late = 'IMG_0099.JPG';
    await page.evaluate(([path, info]) => window.fauxMac.ajoute(path, info), [`${PHONE}/${late}`, { date: '2026:07:14 23:00:00', place: null }]);
    await page.reload();
    await page.waitForFunction((id) => document.querySelector(`[data-id="${id}"]`), `Photos/${PHONE}/${late}`);
    await openFolders();
    await page.getByRole('button', { name: 'Ranger…' }).first().click();
    await page.getByRole('listitem').filter({ hasText: 'Téléphone' }).getByRole('button', { name: 'Ranger…' }).click();
    await page.getByText('1 fichier dans 1 dossier').waitFor();
    await page.getByText('vers votre dossier de ce jour, dans 2026/2026-07', { exact: false }).waitFor();
    // Le dossier existe déjà : son nom ne se change pas ici, et il n'est pas proposé comme dossier à ranger.
    assert.equal(await page.getByRole('textbox', { name: 'Nom du dossier 2026-07-14' }).count(), 0);
    assert.equal(await page.getByRole('switch').count(), 1);
    await capture('15-rangement-ajout');
    await page.getByRole('button', { name: 'Ranger…' }).click();
    await page.getByRole('dialog', { name: 'Ranger 1 fichier ?' }).getByRole('button', { name: 'Ranger' }).click();
    await page.waitForFunction((path) => window.fauxMac.disque().includes(path), `Téléphone/2026/2026-07/2026-07-14 Lyon/${late}`);
    await page.getByRole('button', { name: 'Ranger…' }).first().click();
    await page.getByRole('listitem').filter({ hasText: 'Téléphone' }).getByRole('button', { name: 'Ranger…' }).click();
    await page.getByText('Rien à déplacer. Pour ranger aussi un de vos dossiers nommés').waitFor();
  });

  assert.deepEqual(pageErrors, []);
});

test('favoris qui suivent un fichier déplacé hors de MetaMap', async (t) => {
  const MOVED = 'Archives/Été 2026/Plage.JPG';
  const FAVORITE = `${PHONE}/IMG_0003.JPG`;
  const isFavorite = (path) => page.waitForFunction((id) => window.fauxMac.bibliotheque.favorites === JSON.stringify([id]), `Photos/${path}`);
  const isIdentified = (path) => page.waitForFunction((id) => JSON.parse(window.fauxMac.bibliotheque.fingerprints ?? '{}')[id], `Photos/${path}`);

  await t.test('retrouve une photo déplacée et renommée pendant que l’application était fermée', async () => {
    await openMac({ files: FILES });
    await isIdentified(FAVORITE);
    await page.evaluate(([from, to]) => window.fauxMac.deplace(from, to), [FAVORITE, MOVED]);
    await page.reload();
    await page.getByText('1 fichier déplacé retrouvé').waitFor();
    await isFavorite(MOVED);
    await isIdentified(MOVED);
    await capture('17-fichier-retrouve');
  });

  await t.test('ne cherche pas ailleurs les photos d’un disque débranché', async () => {
    // Une copie identique existe : elle ne doit pas prendre la place de l'original.
    await page.evaluate(([path, contenu]) => window.fauxMac.ajoute(path, { contenu }), ['Travail/copie.jpg', FAVORITE]);
    await page.evaluate(() => window.fauxMac.debranche(true));
    await page.reload();
    await page.waitForTimeout(2500);
    await isFavorite(MOVED);
    await page.evaluate(() => window.fauxMac.debranche(false));
    await page.reload();
    await page.waitForFunction((id) => document.querySelector(`[data-id="${id}"]`), 'Photos/Travail/copie.jpg');
    await page.waitForTimeout(2500);
    await isFavorite(MOVED);
  });

  await t.test('ne confond pas avec une autre photo qui a pris le même nom', async () => {
    await page.evaluate(
      ([from, to]) => {
        window.fauxMac.deplace(from, to);
        window.fauxMac.ajoute(from, { date: '2026:08:02 12:00:00', place: null, taille: 1234 });
      },
      [MOVED, 'Téléphone/Plage.JPG'],
    );
    await page.reload();
    await page.getByText('1 fichier déplacé retrouvé').waitFor();
    await isFavorite('Téléphone/Plage.JPG');
  });

  assert.deepEqual(pageErrors, []);
});

test('copie dans un dossier', async (t) => {
  const select = async (...names) => {
    for (const name of names) await page.locator(`[data-id="Photos/${PHONE}/${name}"]`).click({ modifiers: ['ControlOrMeta'] });
  };
  const copy = async () => {
    await page.getByRole('button', { name: 'Copier dans un dossier…' }).click();
    await page.getByText('Copie dans « Clé USB »').waitFor();
    await page.waitForFunction(() => window.fauxMac.finitCopie);
  };
  const finish = (report = {}) => page.evaluate((value) => window.fauxMac.finitCopie(value), report);

  await t.test('emporte les fichiers d’informations et montre l’avancement', async () => {
    await openMac({ files: FILES });
    await page.locator(`[data-id="Photos/${PHONE}/IMG_0001.JPG"]`).waitFor();
    await select('IMG_0001.JPG', 'IMG_0050.JPG');
    await copy();
    const [request] = await page.evaluate(() => window.fauxMac.copies);
    assert.equal(request.destination, '/Volumes/Clé USB');
    assert.deepEqual(request.groups.sort(), [[`${PHONE}/IMG_0001.JPG`, `${PHONE}/IMG_0001.AAE`], [`${PHONE}/IMG_0050.JPG`]]);
    await page.evaluate(() => window.fauxMac.progression({ files: 1, totalFiles: 3, bytes: 500, totalBytes: 1000 }));
    await page.getByText('1 sur 3').waitFor();
    await capture('18-copie');
    await finish();
    await page.getByText('2 fichiers copiés dans « Clé USB »').waitFor();
    await page.getByText('Copies relues et identiques, dates gardées. 1 fichier d’informations copié avec.').waitFor();
    assert.equal(await page.getByText('Copie dans « Clé USB »').count(), 0);
  });

  await t.test('dit quand la place manque, et s’arrête à la demande', async () => {
    await select('IMG_0002.JPG');
    await copy();
    await finish({ copied: [], stopped: 'full', needed: 5_000_000_000, available: 1_000_000_000 });
    await page.getByText('Pas assez de place dans « Clé USB »').waitFor();
    await page.getByText('Rien n’a été copié.').waitFor();
    await capture('19-copie-place');

    await select('IMG_0002.JPG');
    await copy();
    await page.getByRole('button', { name: 'Arrêter la copie' }).click();
    await page.getByText('Copie arrêtée : ce qui est déjà copié est complet.').waitFor();
  });

  assert.deepEqual(pageErrors, []);
});

test('doublons réunis', async (t) => {
  const COPY = `${PHONE}/IMG_0003.JPG`;
  const KEPT = 'Archives/20190420_Bruges/IMG_0003.JPG';
  const files = {
    // Même photo : l'une est un favori et a la bonne date, l'autre est dans le dossier le plus parlant.
    [COPY]: { contenu: 'a', taille: 6_000_000, date: null, modifie: Date.UTC(2019, 3, 20, 12), etiquettes: { 'com.apple.metadata:_kMDItemUserTags': 'rouge' } },
    [KEPT]: { contenu: 'a', taille: 6_000_000, date: null, modifie: Date.UTC(2022, 0, 5, 12) },
    'Sauvegarde/IMG_0003.JPG': { contenu: 'a', taille: 6_000_000, date: null, modifie: Date.UTC(1980, 0, 1, 12) },
    // Étiquettes différentes : à vérifier.
    'Un/IMG_0010.JPG': { contenu: 'b', taille: 2000, date: '2020:01:01 10:00:00', etiquettes: { 'com.apple.metadata:_kMDItemUserTags': 'bleu' } },
    'Deux/IMG_0010.JPG': { contenu: 'b', taille: 2000, date: '2020:01:01 10:00:00', etiquettes: { 'com.apple.metadata:_kMDItemUserTags': 'vert' } },
    // Semblables à la recherche, différents une fois lus en entier.
    'Un/IMG_0011.JPG': { contenu: 'c', taille: 9_000_000, date: '2020:01:02 10:00:00', abime: true },
    'Deux/IMG_0011.JPG': { contenu: 'c', taille: 9_000_000, date: '2020:01:02 10:00:00', abime: true },
    'Un/IMG_0012.JPG': { taille: 2000, date: '2020:01:03 10:00:00' },
  };
  const file = (path) => page.evaluate((key) => window.fauxMac.fiche(key), path);
  const trash = () => page.evaluate(() => JSON.parse(window.fauxMac.bibliotheque.trash ?? '[]').sort());

  await t.test('montre ce que la copie gardée reprend, et met à part ce qui se contredit', async () => {
    await openMac({ files });
    await page.waitForFunction(() => document.querySelectorAll('[data-id]').length > 0);
    await openCleanup('Doublons');
    await page.getByText('3 copies en trop, 20 Mo et 1 groupe à vérifier').waitFor();
    const group = page.getByRole('region', { name: 'Doublons de IMG_0003.JPG' });
    await group.getByText('La copie gardée reprendra des autres : favori, étiquettes du Finder, date du 20 avril 2019.').waitFor();
    assert.equal(await group.getByRole('listitem').filter({ hasText: 'Gardée' }).getByText('Photos/Archives/20190420_Bruges').count(), 1);
    await page.getByText('À vérifier. Les étiquettes ou les commentaires du Finder diffèrent').waitFor();
    await capture('20-doublons');
  });

  await t.test('réunit les groupes sûrs, et laisse ceux qui ne sont pas identiques', async () => {
    await page.getByRole('button', { name: 'Mettre les 3 copies en trop à la corbeille' }).click();
    await page.getByText('2 copies placées dans la corbeille').waitFor();
    await page.getByText('1 groupe laissé en place').waitFor();
    await page.waitForFunction((id) => JSON.parse(window.fauxMac.bibliotheque.favorites).includes(id), `Photos/${KEPT}`);
    assert.deepEqual(await trash(), [`Photos/Sauvegarde/IMG_0003.JPG`, `Photos/${COPY}`]);
    const kept = await file(KEPT);
    assert.equal(kept.modifie, Date.UTC(2019, 3, 20, 12));
    assert.deepEqual(kept.etiquettes, { 'com.apple.metadata:_kMDItemUserTags': 'rouge' });
    assert.equal((await disk()).length, Object.keys(files).length, 'aucun fichier n’a quitté le disque');
    // Le faux doublon n'est plus proposé.
    await page.getByText('Aucune copie à mettre à la corbeille d’office et 2 groupes à vérifier').waitFor();
    await page.getByRole('region', { name: 'Doublons de IMG_0011.JPG' }).getByText('ces fichiers ne sont pas tous identiques').waitFor();
    await capture('21-doublons-reunis');
  });

  await t.test('l’annulation rend tout, dates et étiquettes comprises', async () => {
    await page.getByRole('button', { name: 'Annuler' }).first().click();
    await page.waitForFunction((path) => window.fauxMac.fiche(path).modifie === Date.UTC(2022, 0, 5, 12), KEPT);
    await page.waitForFunction(() => window.fauxMac.bibliotheque.trash === '[]');
    assert.deepEqual(await favorites(), [`Photos/${COPY}`]);
    assert.deepEqual((await file(KEPT)).etiquettes, {});
    await page.getByText('2 copies en trop, 11,4 Mo et 2 groupes à vérifier').waitFor();
  });

  await t.test('réunit aussi un groupe à vérifier, à la demande', async () => {
    const group = page.getByRole('region', { name: 'Doublons de IMG_0010.JPG' });
    await group.getByRole('listitem').filter({ hasText: 'Photos/Un' }).getByRole('button', { name: 'Garder celle-ci' }).click();
    await group.getByRole('button', { name: 'Mettre l’autre copie à la corbeille' }).click();
    await page.waitForFunction(() => window.fauxMac.bibliotheque.trash === JSON.stringify(['Photos/Deux/IMG_0010.JPG']));
    assert.deepEqual((await file('Un/IMG_0010.JPG')).etiquettes, { 'com.apple.metadata:_kMDItemUserTags': 'bleu' });
  });

  assert.deepEqual(pageErrors, []);
});

test('grand dossier qui en contient un déjà ouvert', async () => {
  const OLD = 40;
  const NEW = 3200;
  const files = {
    ...Object.fromEntries(Array.from({ length: OLD }, (_, index) => [`Zoé/IMG_${index}.JPG`, { date: '2020:07:14 10:00:00' }])),
    ...Object.fromEntries(Array.from({ length: NEW }, (_, index) => [`NAS/IMG_${index}.JPG`, { date: '2026:07:14 10:00:00' }])),
  };
  await openMac({ files, delay: 80, premier: '/Users/essai/Photos/Zoé', choisi: '/Users/essai/Photos' });
  await page.locator('[data-id^="Zoé/"]').first().waitFor();
  await page.getByRole('button', { name: 'Ajouter un dossier' }).first().click();
  await page.getByText('Première lecture de « Photos »').waitFor();
  await page.getByText('3 200 fichiers à lire une première fois').waitFor();
  // Les nouvelles photos s'affichent pendant la lecture, celles déjà ouvertes ne sont pas en double.
  await page.locator('[data-id^="Photos/NAS/"]').first().waitFor();
  assert.ok((await page.evaluate(() => window.fauxMac.lus)) < OLD + NEW, 'affichées avant la fin de la lecture');
  await capture('22-lecture-progressive');
  await page.waitForFunction(() => JSON.parse(window.fauxMac.bibliotheque.folders).map(({ label }) => label).join() === 'Photos');
  assert.equal(await page.evaluate(() => window.fauxMac.lus), OLD + NEW, 'les photos déjà connues ne sont pas relues');
  assert.equal(await page.locator('[data-id^="Zoé/"]').count(), 0);
  assert.deepEqual(pageErrors, []);
});

test('lecture arrêtée, puis reprise', async (t) => {
  const TOTAL = 3200;
  const files = Object.fromEntries(Array.from({ length: TOTAL }, (_, index) => [`DCIM/IMG_${String(index).padStart(4, '0')}.JPG`, { date: '2026:07:14 10:00:00', place: null }]));
  const read = () => page.evaluate(() => window.fauxMac.lus);
  const readAtLeast = (count) => page.waitForFunction((expected) => window.fauxMac.lus >= expected, count);
  /** Fichiers demandés au disque mais pas encore rendus au moment de l'arrêt : relus à la reprise. */
  const IN_FLIGHT = 64 * 4;
  let done = 0;

  await t.test('garde ce qui est lu quand on arrête, et propose de reprendre', async () => {
    await openMac({ files, delay: 80 });
    await readAtLeast(600);
    await page.getByRole('button', { name: 'Arrêter la lecture' }).first().click();
    await page.getByText('Lecture de « Photos » arrêtée').waitFor();
    await capture('16-lecture-arretee');
    done = await read();
    assert.ok(done < TOTAL, `${done} fichiers lus avant l’arrêt`);
    await page.getByRole('button', { name: 'Reprendre' }).click();
    await readAtLeast(done + 600);
    assert.ok((await read()) < TOTAL);
  });

  await t.test('reprend toute seule si l’application est fermée en route', async () => {
    // Le compteur du faux Mac repart de zéro avec la page.
    await page.reload();
    await page.getByText(`« Photos » ajouté : ${TOTAL.toLocaleString('fr-FR')} éléments`).waitFor();
    const last = await read();
    assert.ok(last <= TOTAL - done + IN_FLIGHT, `${last} fichiers lus après la reprise, ${done} l’étaient déjà`);
  });

  assert.deepEqual(pageErrors, []);
});

test('analyse des photos dans les Réglages', async () => {
  const files = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`Bruges/IMG_${index}.JPG`, { date: '2026:07:14 10:00:00', place: null }]));
  const asked = () => page.evaluate(() => window.fauxMac.analyse);
  const askedLast = (what) => page.waitForFunction((expected) => window.fauxMac.analyse.at(-1) === expected, what);
  await openMac({ files });
  await askedLast('demandée');
  await page.getByRole('button', { name: 'Réglages' }).first().click();
  await page.getByText('3 sur 8 photos et vidéos analysées. Reprendra quand le Mac sera branché.').waitFor();
  await page.getByText('3 photos et vidéos, 2,5 Mo sur ce Mac. 1 fichier n’a pas pu être lu par macOS : voir l’onglet Ménage.').waitFor();
  assert.equal(await page.getByRole('progressbar', { name: 'Photos analysées' }).getAttribute('aria-valuenow'), '37');
  await page.getByText('Résultats enregistrés').scrollIntoViewIfNeeded();
  await capture('23-analyse');
  await page.getByRole('button', { name: 'Analyser maintenant' }).click();
  await askedLast('maintenant');

  // La pause est immédiate, puis retenue : la liste suivante part sans analyse.
  await page.getByRole('button', { name: 'Mettre en pause' }).click();
  await page.getByText('3 sur 8 photos et vidéos analysées. En pause.').waitFor();
  await askedLast('sans analyse');
  assert.deepEqual((await asked()).slice(-2), ['pause', 'sans analyse']);
  assert.equal(await page.evaluate(() => JSON.parse(window.fauxMac.bibliotheque.settings).analysis), false);
  await page.getByRole('button', { name: 'Reprendre' }).click();
  await askedLast('demandée');

  await page.locator('div', { has: page.getByText('Résultats enregistrés') }).last().locator('xpath=ancestor-or-self::div[.//button][1]').getByRole('button', { name: 'Effacer' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Effacer' }).click();
  await page.getByText('Aucun pour l’instant.').waitFor();
  assert.ok((await asked()).includes('effacée'));
  assert.deepEqual(pageErrors, []);
});

test('recherche dans le contenu des photos et page Explorer', async () => {
  const photo = (index, info) => [`Bruges/IMG_${index}.JPG`, { date: `2026:07:${10 + index} 10:00:00`, place: null, ...info }];
  const files = Object.fromEntries([
    photo(1, { vu: ['outdoor', 'dog', 'canine', 'beach'], lu: 'Boulangerie Zoé\nouverte le dimanche', codes: ['https://exemple.fr/menu'] }),
    photo(2, { vu: ['dog'] }),
    photo(3, { vu: ['dog', 'sunset_sunrise'] }),
    photo(4, { vu: ['cat'] }),
    photo(5, { lu: 'Château de Bruges' }),
    photo(6, { vu: ['sunset_sunrise'] }),
    photo(7, { vu: ['beach'] }),
    photo(8, { vu: ['beach'] }),
  ]);
  await openMac({ files });
  const search = page.getByRole('searchbox', { name: 'Rechercher dans la bibliothèque' });
  const results = (count, query) => page.getByText(`${count} résultat${count > 1 ? 's' : ''} pour « ${query} »`).waitFor();

  // Contenu, au pluriel ; expression ; texte lu ; contenu et date ensemble.
  await search.fill('chiens');
  await results(3, 'chiens');
  await capture('24-recherche-contenu');
  await search.fill('coucher de soleil');
  await results(2, 'coucher de soleil');
  await search.fill('boulangerie zoe');
  await results(1, 'boulangerie zoe');
  await search.fill('chien plage juillet 2026');
  await results(1, 'chien plage juillet 2026');
  // « chat » demande le mot entier : le château du panneau n'y répond pas.
  await search.fill('chat');
  await results(1, 'chat');
  const asked = await page.evaluate(() => window.fauxMac.recherches.at(-1));
  assert.equal(asked[0].whole, true);
  await search.fill('QR code');
  await results(1, 'QR code');
  await search.fill('zèbre');
  await page.getByText('L’analyse n’a vu que 3 fichiers sur 8 pour l’instant.').waitFor();

  // Page Explorer : seules les collections d'au moins trois photos.
  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await page.getByRole('heading', { name: 'Animaux' }).waitFor();
  assert.deepEqual(await page.locator('main section button').allInnerTexts().then((texts) => texts.map((text) => text.split('\n')[0])), ['Plage et mer', 'Chiens']);
  await capture('25-explorer');
  await page.getByRole('button', { name: /^Chiens/ }).click();
  await page.locator('[data-id]').nth(2).waitFor();
  assert.equal(await page.locator('[data-id]').count(), 3);
  await capture('26-collection');

  // Panneau d'informations : contenu, texte et code ; toucher un contenu le recherche.
  await page.locator('[data-id]').last().click();
  const panel = page.getByRole('complementary', { name: 'Informations' });
  await panel.getByText('ouverte le dimanche').waitFor();
  await panel.getByText('https://exemple.fr/menu').waitFor();
  assert.deepEqual(await panel.getByRole('list', { name: 'Contenu de la photo' }).getByRole('button').allInnerTexts(), ['chien', 'plage']);
  await capture('27-informations');
  // Sans le presse-papiers moderne, la copie passe par l'ancien chemin.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    document.addEventListener('copy', () => (window.copie = document.getSelection()?.toString() || document.activeElement?.value));
  });
  await panel.getByRole('button', { name: 'Copier : texte lu' }).click();
  await panel.getByText('Copié').waitFor();
  assert.equal(await page.evaluate(() => window.copie), 'Boulangerie Zoé\nouverte le dimanche');
  await panel.getByRole('button', { name: 'plage' }).click();
  await results(3, 'plage');
  assert.deepEqual(pageErrors, []);
});

test('doublons : arrêt, dossiers prioritaires et dossiers exclus', async (t) => {
  const copy = (contenu, extra = {}) => ({ contenu, taille: 6_000_000, date: '2024:05:02 10:00:00', ...extra });
  const pairs = Array.from({ length: 40 }, (_, index) => index);
  const files = {
    ...Object.fromEntries(pairs.map((index) => [`Classe/IMG_${index}.JPG`, copy(`c${index}`, { taille: 5_000_000 + index })])),
    ...Object.fromEntries(pairs.map((index) => [`Téléchargements/IMG_${index}.JPG`, copy(`c${index}`, { taille: 5_000_000 + index })])),
    'Sauvegarde/IMG_0.JPG': copy('c0', { taille: 5_000_000 }),
  };
  const trash = () => page.evaluate(() => JSON.parse(window.fauxMac.bibliotheque.trash ?? '[]').sort());
  const slow = (value) => page.evaluate((delay) => void (window.fauxMac.lenteur = delay), value);

  await t.test('« Arrêter » coupe la recherche tout de suite, et elle reste arrêtée', async () => {
    await openMac({ files });
    await page.waitForFunction(() => document.querySelectorAll('[data-id]').length > 0);
    // Lecture du disque au lancement terminée : la suite ne concerne que la page des doublons.
    await page.waitForTimeout(1500);
    await slow(200);
    await openCleanup('Doublons');
    await page.getByText('Recherche des doublons…').waitFor();
    const start = Date.now();
    await page.locator('main').getByRole('button', { name: 'Arrêter', exact: true }).click();
    await page.getByRole('heading', { name: 'Recherche arrêtée' }).waitFor({ timeout: 1000 });
    assert.ok(Date.now() - start < 1000, 'arrêt immédiat');
    // Changer d'onglet ne la relance pas ; « Reprendre » la termine.
    await openCleanup();
    await page.getByText('Recherche arrêtée').waitFor();
    await openCleanup('Doublons');
    await slow(0);
    await page.getByRole('button', { name: 'Reprendre la recherche' }).click();
    await page.getByText('41 copies en trop,').waitFor();
  });

  await t.test('le dossier prioritaire garde sa copie, le dossier exclu ne bouge pas', async () => {
    await page.getByRole('button', { name: 'Dossiers…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Dossiers et doublons' });
    await dialog.getByRole('combobox', { name: 'Règle de Classe' }).selectOption('preferred');
    await dialog.getByRole('combobox', { name: 'Règle de Sauvegarde' }).selectOption('ignored');
    await capture('28-dossiers-doublons');
    await dialog.getByRole('button', { name: 'Terminé' }).click();
    await page.getByText('40 copies en trop,').waitFor();
    await page.getByText('Gardée, dossier prioritaire').first().waitFor();
    assert.equal(await page.getByRole('listitem').filter({ hasText: 'Gardée' }).filter({ hasText: 'Photos/Téléchargements' }).count(), 0);
    const rules = await page.evaluate(() => JSON.parse(window.fauxMac.bibliotheque.folderRules));
    assert.deepEqual([rules.preferred, rules.ignored], [['Photos/Classe'], ['Photos/Sauvegarde']]);
    await capture('29-doublons-prioritaires');
  });

  await t.test('« Arrêter » pendant la mise à la corbeille laisse le reste en place', async () => {
    await slow(60);
    await page.getByRole('button', { name: 'Mettre les 40 copies en trop à la corbeille' }).click();
    await page.getByText('Vérification et mise à la corbeille : 0 sur 40').waitFor();
    await page.locator('main').getByRole('button', { name: 'Arrêter', exact: true }).click();
    await page.getByText('Réunion des doublons arrêtée').waitFor({ timeout: 2000 });
    await page.getByText('40 groupes n’ont pas été touchés.').waitFor();
    assert.deepEqual(await trash(), []);
    await slow(0);
    await page.getByRole('button', { name: 'Mettre les 40 copies en trop à la corbeille' }).click();
    await page.waitForFunction(() => JSON.parse(window.fauxMac.bibliotheque.trash ?? '[]').length === 40);
    assert.ok((await trash()).every((id) => id.startsWith('Photos/Téléchargements/')));
  });
  assert.deepEqual(pageErrors, []);
});

test('onglet Ménage : flous, illisibles, lourds', async (t) => {
  const photo = (index, info = {}) => [`Bruges/IMG_${index}.JPG`, { date: `2026:07:${10 + index} 10:00:00`, place: null, ...info }];
  const files = Object.fromEntries([
    photo(1, { nettete: 1 }),
    photo(2, { nettete: 2 }),
    photo(3, { nettete: 9 }),
    photo(4, { illisible: true }),
    photo(5, { taille: 250_000_000 }),
    photo(6, { papier: true }),
    photo(7),
    photo(8),
  ]);
  const shown = () => page.locator('[data-id]').evaluateAll((tiles) => tiles.map((tile) => tile.dataset.id.split('_')[1]));

  await t.test('un fichier illisible n’apparaît que dans sa page', async () => {
    await openMac({ files });
    await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 7);
    assert.ok(!(await shown()).includes('4.JPG'));
    await openCleanup();
    await page.getByRole('heading', { name: 'Ménage' }).or(page.getByText('De quoi faire de la place.', { exact: false })).first().waitFor();
    await capture('30-menage');
    await openCleanup('Fichiers illisibles');
    await page.getByText('IMG_4.JPG').waitFor();
    await page.getByRole('checkbox', { name: 'Sélectionner IMG_4.JPG' }).click();
    await page.getByText('1 sélectionné').waitFor();
    await capture('31-illisibles');
    await page.keyboard.press('Escape');
    // Un nouvel essai le rend à la galerie, et la carte disparaît.
    await page.getByRole('button', { name: 'Réessayer' }).click();
    await page.getByRole('heading', { name: 'Aucun fichier illisible' }).waitFor();
    await openCleanup();
    assert.equal(await page.locator('main button', { hasText: 'Fichiers illisibles' }).count(), 0);
  });

  await t.test('les photos floues se trient, se gardent et se suppriment', async () => {
    await openCleanup('Photos et vidéos floues');
    await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 2);
    assert.deepEqual(await shown(), ['1.JPG', '2.JPG']);
    await page.getByRole('radio', { name: 'Un peu floues' }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 3);
    await capture('32-floues');
    await page.locator('[data-id$="IMG_2.JPG"]').click({ modifiers: ['ControlOrMeta'] });
    await page.getByRole('button', { name: 'Garder', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 2);
    await page.locator('[data-id$="IMG_1.JPG"]').click({ modifiers: ['ControlOrMeta'] });
    await page.getByRole('toolbar', { name: 'Actions sur la sélection' }).getByRole('button', { name: 'Corbeille' }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 1);
    assert.deepEqual(await page.evaluate(() => [window.fauxMac.bibliotheque.kept, window.fauxMac.bibliotheque.trash]), ['["Photos/Bruges/IMG_2.JPG"]', '["Photos/Bruges/IMG_1.JPG"]']);
    assert.equal((await disk()).length, 8, 'rien n’a quitté le disque');
    await page.getByRole('button', { name: 'Ménage' }).last().click();
    await page.getByText('1 élément que vous avez choisi de garder', { exact: false }).waitFor();
  });
  assert.deepEqual(pageErrors, []);
});

test('panneau Activité et file d’attente', async (t) => {
  const count = 2000;
  const folder = (name) => Array.from({ length: count }, (_, index) => [`${name}/IMG_${index}.JPG`, { date: '2026:07:14 10:00:00' }]);
  const files = Object.fromEntries([...folder('Disque/Un'), ...folder('Disque/Deux'), ...folder('Disque/Trois'), ...folder('NAS/Quatre')]);
  const paths = ['Disque/Un', 'Disque/Deux', 'Disque/Trois', 'NAS/Quatre'].map((path) => `/Volumes/${path}`);
  const panel = () => page.getByRole('complementary', { name: 'Activité' });
  const waiting = () => panel().getByRole('list', { name: 'File d’attente' }).getByRole('listitem').allInnerTexts().then((texts) => texts.map((text) => text.split('\n')[0]));

  await t.test('lit deux disques en même temps, et la file se réordonne en direct', async () => {
    await openMac({ files, root: '/Volumes', delay: 900, premier: paths[0], choisi: paths.slice(1) });
    await page.getByRole('button', { name: 'Ajouter un dossier' }).first().click();
    await page.getByRole('button', { name: 'Détails, courbes et file d’attente' }).click();
    await panel().getByRole('heading', { name: 'Lecture de « Un »' }).waitFor();
    await panel().getByRole('heading', { name: 'Lecture de « Quatre »' }).waitFor();
    assert.deepEqual(await waiting(), ['Deux', 'Trois']);
    // Au clavier, puis à la souris.
    await panel().getByRole('button', { name: 'Déplacer Trois' }).focus();
    await page.keyboard.press('ArrowUp');
    assert.deepEqual(await waiting(), ['Trois', 'Deux']);
    await panel().getByRole('button', { name: 'Déplacer Deux' }).scrollIntoViewIfNeeded();
    const [handle, target] = await Promise.all(['Trois', 'Deux'].map((name) => panel().getByRole('button', { name: `Déplacer ${name}` }).boundingBox()));
    await page.mouse.move(handle.x + 5, handle.y + 10);
    await page.mouse.down();
    await page.mouse.move(target.x + 5, target.y + 25, { steps: 6 });
    await page.mouse.up();
    assert.deepEqual(await waiting(), ['Deux', 'Trois']);
    await panel().getByRole('button', { name: 'Retirer Deux de la file d’attente' }).click();
    assert.deepEqual(await waiting(), ['Trois']);
  });

  await t.test('montre des nombres, une courbe et le bilan', async () => {
    const card = panel().getByRole('region', { name: 'Lecture de « Un »' });
    await card.getByText(/sur 2.000 fichiers/).waitFor();
    await card.getByText(/^\d.* fichiers par seconde$/).waitFor({ timeout: 15_000 });
    await card.getByRole('img', { name: /Vitesse/ }).waitFor();
    await capture('33-activite');
    await panel().getByText('Terminé', { exact: true }).waitFor({ timeout: 30_000 });
    await panel().getByRole('heading', { name: 'Lecture de « Trois »' }).waitFor({ timeout: 30_000 });
    await panel().getByRole('region', { name: 'Lecture de « Trois »' }).getByRole('button', { name: 'Arrêter' }).click();
    await page.getByText('Lecture de « Trois » arrêtée').waitFor();
    await page.keyboard.press('Escape');
    await panel().waitFor({ state: 'detached' });
    const roots = await page.evaluate(() => JSON.parse(window.fauxMac.bibliotheque.folders).map(({ label }) => label).sort());
    assert.deepEqual(roots, ['Quatre', 'Trois', 'Un'].filter((label) => roots.includes(label)));
    assert.ok(roots.includes('Un') && roots.includes('Quatre') && !roots.includes('Deux'));
  });

  await t.test('réglages de l’analyse : options, dossiers écartés et ordre', async () => {
    const list = () => page.evaluate(() => window.fauxMac.liste);
    await page.waitForFunction(() => window.fauxMac.liste?.options.enabled);
    assert.deepEqual((await list()).options, { enabled: true, text: true, onBattery: false, pace: 'normal' });
    await page.getByRole('button', { name: 'Réglages' }).first().click();
    await page.getByRole('radio', { name: 'Rapide' }).click();
    await page.getByRole('switch', { name: 'Lire le texte des photos' }).click();
    await page.getByRole('switch', { name: 'Continuer l’analyse sur batterie' }).click();
    await page.waitForFunction(() => window.fauxMac.liste.options.onBattery);
    assert.deepEqual((await list()).options, { enabled: true, text: false, onBattery: true, pace: 'fast' });
    await page.getByRole('button', { name: 'Choisir…' }).last().click();
    await page.getByRole('dialog', { name: 'Dossiers à analyser' }).getByRole('switch', { name: 'Ne pas analyser Quatre' }).click();
    await page.waitForFunction(() => window.fauxMac.liste.items.some(([path, analyse]) => path.startsWith('NAS/') && !analyse));
    await capture('34-dossiers-analyse');
    assert.deepEqual(await page.evaluate(() => window.fauxMac.oublies), ['NAS/Quatre']);
    await page.getByRole('button', { name: 'Terminé' }).click();
    await page.getByText('Tous, sauf « Quatre ».').scrollIntoViewIfNeeded();
    await capture('35-reglages-analyse');
    await page.getByRole('button', { name: 'Détails' }).first().click();
    await panel().getByRole('heading', { name: 'Analyse des photos' }).waitFor();
    await capture('36-activite-analyse');
  });
  assert.deepEqual(pageErrors, []);
});
