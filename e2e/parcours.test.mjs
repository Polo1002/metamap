// Essai de bout en bout de la version web : une petite bibliothèque est fabriquée (photos avec
// date, appareil et lieu dans les EXIF, une capture d'écran, une copie exacte), puis on parcourt
// l'interface comme un utilisateur.
//
//   npm run build && npm run e2e
//
// Variables : E2E_BROWSER (chromium par défaut, ou webkit), E2E_CAPTURES (dossier où enregistrer
// des captures d'écran de chaque étape), E2E_BASE (sous-dossier où la page est servie, comme sur
// GitHub Pages : compilez alors avec la même base, npx vite build --base /metamap/).

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync, copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const playwright = require('playwright-core');
const piexif = require('piexifjs');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4180;
const BASE = process.env.E2E_BASE ?? '/';
const URL = `http://localhost:${PORT}${BASE}`;
const BROWSER = process.env.E2E_BROWSER ?? 'chromium';
const CAPTURES = process.env.E2E_CAPTURES;
const VIEWPORT = { width: 1440, height: 900 };

// ---------------------------------------------------------------------------
// Bibliothèque d'essai
// ---------------------------------------------------------------------------

const LYON = [45.764, 4.8357];
const PARIS = [48.8566, 2.3522];

/** Fichiers fabriqués : chemin, couleur, appareil, date de prise de vue et lieu. */
const PHOTOS = [
  { path: '2024-07 Lyon/IMG_0001.jpg', color: '#d9452b', camera: ['Apple', 'iPhone 13 Pro'], date: '2024:07:14 10:00:00', place: LYON },
  { path: '2024-07 Lyon/IMG_0002.jpg', color: '#e08a2e', camera: ['Apple', 'iPhone 13 Pro'], date: '2024:07:14 10:20:00', place: LYON },
  { path: '2024-07 Lyon/IMG_0003.jpg', color: '#3a7d44', camera: ['Apple', 'iPhone 13 Pro'], date: '2024:07:14 10:40:00', place: LYON },
  { path: '2024-07 Lyon/IMG_0004.jpg', color: '#2b6cb0', camera: ['Apple', 'iPhone 13 Pro'], date: '2024:07:14 11:00:00', place: LYON },
  { path: '2024-07 Lyon/DSC_0100.jpg', color: '#6b46c1', camera: ['Canon', 'Canon EOS R6'], date: '2024:07:14 10:30:00', place: null },
  { path: '2023-12 Paris/IMG_0200.jpg', color: '#285e61', camera: ['Apple', 'iPhone 11'], date: '2023:12:24 18:00:00', place: PARIS },
  { path: '2023-12 Paris/IMG_0201.jpg', color: '#975a16', camera: ['Apple', 'iPhone 11'], date: '2023:12:24 18:05:00', place: PARIS },
];
const SCREENSHOT = 'Captures/Capture d’écran 2024-03-01 à 10.00.00.png';
const COPY = 'Copies/IMG_0001 (1).jpg';
const TOTAL = PHOTOS.length + 2;

const exifDate = (text) => new Date(text.replace(/^(\d+):(\d+):(\d+)/, '$1-$2-$3').replace(' ', 'T'));

/** Image dessinée par le navigateur : un dégradé et le nom du fichier. */
async function drawImage(page, { color, label, type }) {
  return page.evaluate(
    ({ color, label, type }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 480;
      const context = canvas.getContext('2d');
      const gradient = context.createLinearGradient(0, 0, 640, 480);
      gradient.addColorStop(0, color);
      gradient.addColorStop(1, '#111');
      context.fillStyle = gradient;
      context.fillRect(0, 0, 640, 480);
      context.fillStyle = '#fff';
      context.font = 'bold 40px sans-serif';
      context.fillText(label, 32, 440);
      return canvas.toDataURL(type, 0.85);
    },
    { color, label, type },
  );
}

function exifFor(photo) {
  const zeroth = { [piexif.ImageIFD.Make]: photo.camera[0], [piexif.ImageIFD.Model]: photo.camera[1], [piexif.ImageIFD.DateTime]: photo.date };
  const exif = { [piexif.ExifIFD.DateTimeOriginal]: photo.date, [piexif.ExifIFD.FNumber]: [18, 10], [piexif.ExifIFD.ISOSpeedRatings]: 64 };
  const gps = {};
  if (photo.place) {
    const [lat, lon] = photo.place;
    gps[piexif.GPSIFD.GPSLatitudeRef] = lat >= 0 ? 'N' : 'S';
    gps[piexif.GPSIFD.GPSLatitude] = piexif.GPSHelper.degToDmsRational(Math.abs(lat));
    gps[piexif.GPSIFD.GPSLongitudeRef] = lon >= 0 ? 'E' : 'W';
    gps[piexif.GPSIFD.GPSLongitude] = piexif.GPSHelper.degToDmsRational(Math.abs(lon));
  }
  return piexif.dump({ '0th': zeroth, Exif: exif, GPS: gps });
}

function writeDataUrl(path, dataUrl, date) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.from(dataUrl.split(',')[1], 'base64'));
  utimesSync(path, date, date);
}

/** Légende d'un logiciel de photo, à côté d'une information propre à l'image d'origine. */
function withXmp(dataUrl) {
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" GCamera:MicroVideo="1"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">Vue sur la Saône</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta>`;
  const jpeg = Buffer.from(dataUrl.split(',')[1], 'base64');
  const data = Buffer.from(`http://ns.adobe.com/xap/1.0/\0${xmp}`);
  const segment = Buffer.concat([Buffer.from([0xff, 0xe1, (data.length + 2) >> 8, (data.length + 2) & 255]), data]);
  return `data:image/jpeg;base64,${Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]).toString('base64')}`;
}

async function makeLibrary(page, folder) {
  for (const photo of PHOTOS) {
    const jpeg = await drawImage(page, { color: photo.color, label: photo.path.split('/').pop(), type: 'image/jpeg' });
    const complete = piexif.insert(exifFor(photo), jpeg);
    writeDataUrl(join(folder, photo.path), photo.path.endsWith('IMG_0003.jpg') ? withXmp(complete) : complete, exifDate(photo.date));
  }
  const png = await drawImage(page, { color: '#4a5568', label: 'Capture', type: 'image/png' });
  writeDataUrl(join(folder, SCREENSHOT), png, new Date('2024-03-01T10:00:00'));
  mkdirSync(dirname(join(folder, COPY)), { recursive: true });
  copyFileSync(join(folder, PHOTOS[0].path), join(folder, COPY));
}

// ---------------------------------------------------------------------------
// Serveur et navigateur
// ---------------------------------------------------------------------------

let server;
let browser;
let page;
let folder;
const pageErrors = [];

async function waitForServer() {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(URL)).ok) return;
    } catch {
      // Pas encore prêt.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Le serveur ne répond pas sur ${URL}`);
}

async function capture(name) {
  if (!CAPTURES) return;
  mkdirSync(CAPTURES, { recursive: true });
  await page.screenshot({ path: join(CAPTURES, `${name}.png`) });
}

const statusText = () => page.locator('footer p').first().textContent();
const navButton = (label) => page.locator('aside[aria-label="Navigation"] button', { hasText: label });
const toast = (text) => page.locator('[role="status"], [role="alert"]').filter({ hasText: text }).first();

before(async () => {
  assert.ok(existsSync(join(ROOT, 'dist/index.html')), 'Compilez d’abord la version web : npm run build');
  server = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(PORT), '--strictPort', '--base', BASE], { cwd: ROOT, stdio: 'ignore' });
  await waitForServer();
  browser = await playwright[BROWSER].launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, acceptDownloads: true, locale: 'fr-FR', timezoneId: 'Europe/Paris' });
  // Ni fonds de carte ni noms de lieux en ligne : l'essai ne dépend pas d'Internet.
  await context.route(/openstreetmap\.(org|fr)/, (route) => route.abort());
  page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));

  folder = join(mkdtempSync(join(tmpdir(), 'metamap-e2e-')), 'Bibliotheque');
  await makeLibrary(page, folder);
});

after(async () => {
  await browser?.close();
  server?.kill();
  if (folder) rmSync(dirname(folder), { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Parcours
// ---------------------------------------------------------------------------

test('parcours de la version web', async (t) => {
  await t.test('importe un dossier et affiche le bilan', async () => {
    await page.goto(URL);
    await page.locator('input[type=file][webkitdirectory]').setInputFiles(folder);
    await page.waitForFunction((count) => document.querySelectorAll('[data-id]').length === count, TOTAL, { timeout: 60_000 });
    await page.waitForFunction(() => document.querySelector('footer p')?.textContent?.includes('éléments'));
    assert.match(await statusText(), new RegExp(`^${TOTAL} éléments, \\d+ Ko$`));
    assert.match(await navButton('Captures d').textContent(), /1$/);
    await capture('01-galerie');
  });

  await t.test('filtre par lieu et par appareil', async () => {
    const filters = page.getByRole('group', { name: 'Filtres' });
    await filters.getByRole('button', { name: /Sans lieu/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 2);
    await filters.getByRole('button', { name: /Sans lieu/ }).click();
    await filters.getByRole('button', { name: /Appareil/ }).click();
    await page.getByRole('menuitemradio', { name: /Canon EOS R6/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 1);
    assert.match(await statusText(), /^1 sur 9 éléments avec les filtres/);
    await page.getByRole('button', { name: 'Effacer les filtres' }).first().click();
    await page.waitForFunction((count) => document.querySelectorAll('[data-id]').length === count, TOTAL);
  });

  await t.test('ajoute un lieu à la main, puis l’annule avec ⌘Z', async () => {
    await page.locator('[data-id$="DSC_0100.jpg"]').click();
    const info = page.locator('aside[aria-label="Informations"]');
    await info.getByText('Pas de coordonnées GPS').waitFor();
    await info.getByRole('button', { name: 'Ajouter un lieu…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Lieu de DSC_0100.jpg' });
    // Suggestion : les iPhone ont pris des photos à Lyon dans la même demi-heure.
    await dialog.getByRole('button', { name: /Lyon\s*10 min/ }).waitFor();
    await dialog.getByRole('searchbox', { name: 'Rechercher une ville' }).fill('Villeurbanne');
    await dialog.getByRole('option', { name: /Villeurbanne/ }).click();
    await dialog.getByText(/Villeurbanne, France/).waitFor();
    await capture('02-lieu');
    await dialog.getByRole('button', { name: 'Enregistrer le lieu' }).click();
    await toast('Lieu enregistré').waitFor();
    await info.getByText('Lieu ajouté dans MetaMap', { exact: false }).waitFor();

    await page.keyboard.press('ControlOrMeta+z');
    await toast('Annulé').waitFor();
    await info.getByText('Pas de coordonnées GPS').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').first().waitFor({ state: 'detached' });
  });

  await t.test('range une photo dans les favoris et un nouvel album', async () => {
    const tile = page.locator('[data-id$="IMG_0002.jpg"]');
    await tile.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Ajouter aux favoris' }).click();
    assert.match(await navButton('Favoris').textContent(), /1$/);

    await tile.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Ajouter à un album' }).click();
    await page.getByRole('menuitem', { name: 'Nouvel album…' }).click();
    await page.getByRole('dialog').getByRole('textbox').fill('Lyon 2024');
    await page.keyboard.press('Enter');
    await navButton('Lyon 2024').waitFor();
    assert.match(await navButton('Lyon 2024').textContent(), /1$/);
  });

  await t.test('un favori suit sa photo renommée dans un autre dossier', async () => {
    await page.waitForFunction(() => (localStorage.getItem('metamap_fingerprints') ?? '').includes('IMG_0002.jpg'));
    renameSync(join(folder, '2024-07 Lyon/IMG_0002.jpg'), join(folder, '2023-12 Paris/Fourvière.jpg'));
    await page.locator('input[type=file][webkitdirectory]').setInputFiles(folder);
    await toast('1 fichier déplacé retrouvé').waitFor();
    const saved = await page.evaluate(() => [localStorage.getItem('metamap_favorites'), localStorage.getItem('metamap_albums')].join());
    assert.ok(!saved.includes('IMG_0002.jpg'), saved);
    assert.match(await navButton('Favoris').textContent(), /1$/);
    assert.match(await navButton('Lyon 2024').textContent(), /1$/);
  });

  await t.test('une copie retouchée garde la date, le lieu et la légende', async () => {
    await page.locator('[data-id$="IMG_0003.jpg"]').click();
    await page.getByRole('button', { name: 'Retoucher une copie' }).click();
    const editor = page.getByRole('dialog', { name: 'Retouche de IMG_0003.jpg' });
    await editor.getByRole('button', { name: 'Carré' }).click();
    const save = editor.getByRole('button', { name: 'Télécharger la copie' });
    await page.waitForFunction((button) => !button.disabled, await save.elementHandle());
    await page.waitForTimeout(300);
    const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
    const path = join(dirname(folder), 'retouche.jpg');
    await download.saveAs(path);
    const copy = readFileSync(path, 'latin1');
    const exif = piexif.load(copy);
    assert.equal(exif.Exif[piexif.ExifIFD.DateTimeOriginal], '2024:07:14 10:40:00');
    assert.equal(exif['0th'][piexif.ImageIFD.Model], 'iPhone 13 Pro');
    assert.deepEqual(exif.GPS, piexif.load(exifFor(PHOTOS[2])).GPS);
    assert.ok(copy.includes('Vue sur la Sa'), 'la légende est gardée');
    assert.ok(!copy.includes('MicroVideo'), 'ce qui décrit l’ancienne image est retiré');
    await page.keyboard.press('Escape');
    await page.locator('[data-viewer]').waitFor({ state: 'detached' });
  });

  await t.test('trouve la copie exacte et la met à la corbeille', async () => {
    await navButton('Ménage').click();
    await page.locator('main button', { hasText: 'Doublons' }).click();
    await page.getByText('1 copie en trop', { exact: false }).waitFor({ timeout: 30_000 });
    // La copie au nom « (1) » est proposée à la corbeille, l'original est gardé.
    const section = page.getByRole('region', { name: 'Doublons de IMG_0001.jpg' });
    await section.getByText('Gardée').waitFor();
    await capture('03-doublons');
    await page.getByRole('button', { name: 'Mettre la copie en trop à la corbeille' }).click();
    await page.getByText('Aucun doublon').waitFor();
    assert.match(await navButton('Corbeille').textContent(), /1$/);
    assert.equal(await page.locator('[data-id="Bibliotheque/Copies/IMG_0001 (1).jpg"]').count(), 0);
  });

  await t.test('ouvre la palette de commandes et passe en thème sombre', async () => {
    await navButton('Photos et vidéos').click();
    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.getByRole('dialog', { name: 'Palette de commandes' });
    await palette.getByRole('combobox', { name: 'Rechercher une commande' }).or(palette.getByRole('textbox')).first().fill('sombre');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
    await capture('04-sombre');
  });

  await t.test('exporte les informations de la sélection en CSV', async () => {
    await page.locator('[data-id$="IMG_0003.jpg"]').click({ modifiers: ['ControlOrMeta'] });
    await page.locator('[data-id$="IMG_0004.jpg"]').click({ modifiers: ['ControlOrMeta'] });
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Exporter les informations (CSV)…' }).click()]);
    const path = join(dirname(folder), 'export.csv');
    await download.saveAs(path);
    const lines = readFileSync(path, 'utf-8').trimEnd().split('\r\n');
    assert.equal(lines.length, 3);
    assert.ok(lines[0].startsWith('\uFEFFNom;Dossier;'), JSON.stringify(lines[0].slice(0, 30)));
    assert.match(lines.slice(1).join('\n'), /IMG_0003\.jpg;Bibliotheque\/2024-07 Lyon;.*Apple iPhone 13 Pro.*45,764/);
  });

  await t.test('affiche les photos d’un lieu en grand, puis revient à la carte', async () => {
    await page.keyboard.press('Escape');
    await navButton('Lieux').click();
    // La photo remplit son cadre sans en dépasser, malgré la feuille de style de Leaflet.
    await page.waitForFunction(() => document.querySelectorAll('.photo-pin__frame img[src]').length === 2);
    const pins = await page.evaluate(() =>
      [...document.querySelectorAll('.photo-pin__frame')].map((frame) => {
        const image = frame.querySelector('img');
        return [image.offsetWidth - frame.clientWidth, image.offsetHeight - frame.clientHeight];
      }),
    );
    assert.deepEqual(pins, [
      [0, 0],
      [0, 0],
    ]);

    await page.locator('.photo-pin', { hasText: '4' }).click();
    const place = page.getByRole('complementary', { name: 'Photos de ce lieu' });
    await place.getByRole('heading', { name: 'Lyon, France' }).waitFor();
    const side = (await place.boundingBox()).width;
    await place.getByRole('button', { name: 'Afficher en grand' }).click();
    await place.getByRole('heading', { name: 'Juillet 2024' }).waitFor();
    const { width } = await place.boundingBox();
    assert.ok(width > 2 * side, `${width} px en grand, ${side} px à côté de la carte`);
    assert.equal(await place.locator('[data-id]').count(), 4);
    await capture('05-lieu');

    // Échap ferme d'abord la photo, puis le lieu ; l'épingle suivante s'ouvre directement en grand.
    await place.locator('[data-id]').first().click();
    await page.locator('[data-viewer]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('[data-viewer]').waitFor({ state: 'detached' });
    assert.equal(await place.count(), 1);
    await page.keyboard.press('Escape');
    await place.waitFor({ state: 'detached' });
    await page.locator('.photo-pin', { hasText: '2' }).click();
    await place.getByRole('heading', { name: 'Décembre 2023' }).waitFor();

    // La bande du mois s'arrête tout en haut du panneau, et la fenêtre elle-même ne défile pas.
    await page.setViewportSize({ width: 900, height: 300 });
    const gap = await place.locator('.overflow-y-auto').evaluate(async (panel) => {
      panel.scrollTop = 60;
      await new Promise((resolve) => setTimeout(resolve, 200));
      const band = panel.querySelector('[data-group-title="stuck"]');
      return { scrolled: panel.scrollTop, gap: band && band.getBoundingClientRect().top - panel.getBoundingClientRect().top };
    });
    assert.ok(gap.scrolled > 30, 'le panneau doit défiler pour cet essai');
    assert.equal(gap.gap, 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight), 0);
    await page.setViewportSize(VIEWPORT);
  });

  await t.test('range les onglets en les faisant glisser, ou au clavier', async () => {
    await navButton('Réglages').click();
    const tabs = page.getByRole('list', { name: 'Onglets de la barre latérale' });
    const row = (id) => tabs.locator(`[data-nav="${id}"]`);
    const middle = async (id) => {
      const box = await row(id).boundingBox();
      return [box.x + box.width / 2, box.y + box.height / 2];
    };
    const sidebar = () => page.locator('aside[aria-label="Navigation"] nav button').allInnerTexts();
    const firstTabs = async () => (await sidebar()).slice(0, 4).map((text) => text.split('\n')[0].trim());

    await row('favorites').evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const [x, from] = await middle('favorites');
    const [, to] = await middle('places');
    await page.mouse.move(x, from);
    await page.mouse.down();
    await page.mouse.move(x, to - 4, { steps: 8 });
    await capture('06-onglets');
    await page.mouse.up();
    // Passé de Collections à Bibliothèque, juste avant Lieux.
    assert.deepEqual(await firstTabs(), ['Photos et vidéos', 'Favoris', 'Lieux', 'Dossiers']);

    await page.getByRole('button', { name: 'Déplacer Favoris' }).focus();
    await page.keyboard.press('ArrowDown');
    assert.deepEqual(await firstTabs(), ['Photos et vidéos', 'Lieux', 'Favoris', 'Dossiers']);
    await page.getByRole('button', { name: 'Rétablir l’ordre par défaut' }).click();
    assert.deepEqual(await firstTabs(), ['Photos et vidéos', 'Lieux', 'Dossiers', 'Favoris']);
  });

  await t.test('la frise chronologique remplace l’ascenseur de la fenêtre', async () => {
    // Assez de photos, sur assez de mois, pour que la frise apparaisse.
    const many = join(dirname(folder), 'Frise');
    mkdirSync(many);
    for (let i = 0; i < 130; i++) {
      const path = join(many, `IMG_${1000 + i}.png`);
      copyFileSync(join(folder, SCREENSHOT), path);
      const date = new Date(2024, i % 5, 1 + (i % 28), 12);
      utimesSync(path, date, date);
    }
    const other = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: 'fr-FR' })).newPage();
    other.on('pageerror', (error) => pageErrors.push(error.message));
    await other.goto(URL);
    await other.locator('input[type=file][webkitdirectory]').setInputFiles(many);
    await other.getByRole('slider', { name: 'Frise chronologique' }).waitFor({ timeout: 30_000 });

    // Glisser sur la frise, même quand la souris en sort, ne sélectionne ni les textes ni les photos.
    const rail = await other.getByRole('slider', { name: 'Frise chronologique' }).boundingBox();
    await other.mouse.move(rail.x + 40, rail.y + 60);
    await other.mouse.down();
    await other.mouse.move(700, 600, { steps: 10 });
    await other.mouse.move(500, 20, { steps: 10 });
    await other.mouse.up();
    assert.equal(await other.evaluate(() => getSelection().toString()), '');
    assert.equal(await other.evaluate(() => document.documentElement.classList.contains('is-scrubbing')), false);

    // Le titre suivant pousse la bande du mois en cours : les deux ne se recouvrent jamais.
    await other.getByRole('slider', { name: 'Frise chronologique' }).focus();
    await other.keyboard.press('Home');
    await other.keyboard.press('ArrowDown');
    await other.waitForTimeout(200);
    const bands = await other.evaluate(async () => {
      const titles = () => [...document.querySelectorAll('[data-group-title]')].map((band) => band.getBoundingClientRect()).sort((a, b) => a.top - b.top);
      const second = window.scrollY;
      const result = [];
      for (const delta of [-60, -30, 0, 30]) {
        window.scrollTo(0, second + delta);
        await new Promise((resolve) => setTimeout(resolve, 150));
        const near = titles().filter((band) => band.bottom > 65 && band.top < 200);
        result.push({ delta, top: Math.round(near[0].top - 65), overlap: near.length > 1 && near[0].bottom > near[1].top + 1 });
      }
      return result;
    });
    assert.deepEqual(bands, [
      { delta: -60, top: 0, overlap: false },
      { delta: -30, top: -18, overlap: false },
      { delta: 0, top: 0, overlap: false },
      { delta: 30, top: 0, overlap: false },
    ]);

    const hidden = () => other.evaluate(() => document.documentElement.classList.contains('has-timeline'));
    assert.equal(await hidden(), true);
    await other.locator('aside[aria-label="Navigation"] button', { hasText: 'Réglages' }).click();
    assert.equal(await hidden(), false);
    // Pas d'effet élastique en bout de page, sur aucune des deux.
    assert.equal(await other.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY), 'none');
    await other.context().close();
  });

  await t.test('aucune erreur dans la page', () => {
    assert.deepEqual(pageErrors, []);
  });
});
