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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, copyFileSync } from 'node:fs';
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

async function makeLibrary(page, folder) {
  for (const photo of PHOTOS) {
    const jpeg = await drawImage(page, { color: photo.color, label: photo.path.split('/').pop(), type: 'image/jpeg' });
    writeDataUrl(join(folder, photo.path), piexif.insert(exifFor(photo), jpeg), exifDate(photo.date));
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, locale: 'fr-FR', timezoneId: 'Europe/Paris' });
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

  await t.test('trouve la copie exacte et la met à la corbeille', async () => {
    await navButton('Doublons').click();
    await page.getByText('1 groupe de doublons', { exact: false }).waitFor({ timeout: 30_000 });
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

  await t.test('aucune erreur dans la page', () => {
    assert.deepEqual(pageErrors, []);
  });
});
