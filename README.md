# MetaMap

Galerie photo et vidéo **locale** : MetaMap lit un dossier de votre ordinateur, classe photos et vidéos par mois, les place sur une carte grâce à leurs coordonnées GPS et montre ce que contiennent leurs métadonnées (EXIF, QuickTime).

MetaMap existe en deux versions, qui partagent la même interface :

- une **application Mac**, qui accède directement aux dossiers du disque (voir [Application Mac](#application-mac)) ;
- une **page web**, qui fonctionne dans n'importe quel navigateur récent, sans installation.

Vos fichiers ne sont jamais envoyés en ligne : ils sont lus sur votre ordinateur.

## Fonctionnalités

- **Galerie** en rangées justifiées, groupée par mois (ou par appareil, par format selon le tri). Taille des vignettes réglable (curseur, ⌘+ et ⌘−, pincement du pavé tactile). Le mois en cours reste affiché en haut pendant le défilement, chaque mois se sélectionne d'un clic, et une frise chronologique à droite permet de sauter d'une année ou d'un mois à l'autre. Seules les rangées proches de l'écran existent dans la page : défilement, tri et recherche restent instantanés avec des dizaines de milliers de photos. Les miniatures à l'écran passent en premier, celles qu'on a dépassées sont abandonnées.
- **Import progressif** : les photos d'un nouveau dossier s'affichent au fur et à mesure de la lecture, les plus récentes d'abord.
- **Formats** : JPEG, PNG, GIF, WebP, AVIF, HEIC/HEIF (photos d'iPhone, converties à la volée si le navigateur ne les lit pas), BMP, TIFF ; vidéos MP4, MOV, M4V, WebM, MKV, AVI, 3GP.
- **Carte des lieux** : épingles regroupées avec vignettes, liste des lieux par pays puis par ville (filtrable), photos d'un lieu ou de toute la zone affichée (elle suit la carte). Le nom de la ville est trouvé sans connexion parmi 31 700 villes (GeoNames) ; un nom plus précis peut être demandé à OpenStreetMap Nominatim (désactivable).
- **Visionneuse** : bande de vignettes en bas, diaporama (4 secondes par photo, les vidéos jusqu'au bout), plein écran, zoom à la molette ou au pavé tactile sous le curseur, déplacement, mini-carte, navigation au clavier, panneau d'informations (date, appareil, objectif, réglages, cadence et codec des vidéos, dimensions, lieu, toutes les métadonnées).
- **Retouche d'une copie** : recadrage (formats prédéfinis), rotation, luminosité, contraste, saturation ; la copie est enregistrée en JPEG avec les métadonnées de l'original (à côté de l'original dans l'application Mac, dans les téléchargements dans la version web). L'original n'est jamais modifié.
- **Organisation** : favoris, albums, corbeille avec annulation, recherche sans accents sur plusieurs mots (nom, dossier, mois, appareil, réglages, format, dimensions), sélection multiple (Maj+clic pour une plage).
- **Dossiers** : arborescence avec masquage des sous-dossiers ; rouvrir un dossier ne relit que les fichiers ajoutés ou modifiés.
- **Pictogrammes de contrôle** : résolution (8K, moins de 4K), lieu manquant, métadonnées pauvres ; affichés au survol, ou en permanence (Réglages).
- **Sauvegarde** : favoris, albums, corbeille et réglages s'exportent dans un fichier et s'importent (Réglages > Données) ; l'application Mac garde en plus une copie par jour.
- Glisser-déposer de dossiers, thème clair, sombre ou automatique, navigation personnalisable, interface utilisable au clavier et sur mobile.

### Raccourcis clavier

| Touche | Action |
| --- | --- |
| `/` | Rechercher |
| `Ctrl`/`Cmd` + `A` | Tout sélectionner |
| `Ctrl`/`Cmd` + `+` `-` | Agrandir ou réduire les vignettes |
| `Échap` | Quitter la sélection, le diaporama, le plein écran, puis la visionneuse |
| `←` `→` | Élément précédent ou suivant |
| `I` | Panneau d'informations |
| `F` | Ajouter ou retirer des favoris |
| `Suppr` | Mettre à la corbeille |
| `+` `-` `0` | Zoomer, dézoomer, vue entière |
| `Espace` | Mettre le diaporama en pause ou le reprendre |

## Confidentialité

- Les photos et vidéos sont lues localement ; aucune n'est transmise. L'application Mac ne peut lire que les dossiers que vous avez ouverts vous-même.
- Les **fonds de carte** viennent d'OpenStreetMap (seules les coordonnées des tuiles affichées sont demandées).
- Le **nom de la ville** (liste des lieux, panneau d'informations) est trouvé sur l'ordinateur, sans connexion. Un nom plus précis (rue, quartier) est demandé au service Nominatim d'OpenStreetMap avec des coordonnées arrondies (environ 100 m), seulement à l'ouverture d'un lieu ; ce réglage se désactive dans Réglages > Carte.
- Favoris, albums, corbeille, dossiers masqués et réglages sont enregistrés localement : dans le stockage du navigateur pour la version web, dans un fichier de l'application sur Mac. Les métadonnées déjà lues sont gardées pour accélérer les ouvertures suivantes.

## Application Mac

L'application Mac (macOS 13 ou plus récent) est construite avec [Tauri](https://tauri.app) : elle affiche la même interface dans le moteur de Safari, et une petite partie en Rust (`src-tauri/`) lui donne accès au disque. Par rapport à la page web :

- **Dossiers mémorisés** : les dossiers ajoutés sont rouverts à chaque lancement ; seuls les fichiers nouveaux ou modifiés sont relus. Un dossier introuvable (disque débranché) est signalé dans la page Dossiers.
- **Données dans un fichier, avec sauvegardes** : favoris, albums, corbeille, dossiers et réglages sont enregistrés à chaque changement dans `~/Library/Application Support/com.polo1002.metamap/bibliotheque.json`, sans jamais laisser de fichier à moitié écrit. Avant le premier changement de chaque journée, l'état précédent est copié dans `sauvegardes/` (14 jours gardés) ; Réglages > Données permet de restaurer une copie, d'exporter ou d'importer une sauvegarde. Un fichier abîmé est mis de côté et la dernière copie lisible reprise. Au premier lancement de cette version, les données de l'ancien stockage y sont reprises (sans être effacées).
- **Vraie Corbeille** : vider la corbeille de MetaMap met les fichiers dans la Corbeille du Mac, d'où on peut les récupérer depuis le Finder.
- **Retouches enregistrées à côté de l'original**, sans jamais écraser un fichier existant.
- **Vignettes fabriquées par macOS** (ImageIO pour les photos, AVFoundation pour les vidéos), bien plus rapides, et gardées sur le disque dans `~/Library/Caches/com.polo1002.metamap/thumbnails` (1 Go au plus ; effaçables depuis les Réglages).
- **Photos HEIC affichées directement**, sans conversion.
- **Afficher dans le Finder** et **Copier dans un dossier** remplacent le téléchargement.
- Menus en français, avec **Fichier > Ajouter un dossier…** (⌘O), **Actualiser les dossiers** (⌘R), et **Présentation > Agrandir / Réduire les vignettes** (⌘+ et ⌘−).
- Glisser-déposer de dossiers depuis le Finder ; un dossier peut aussi être passé au lancement : `open -a MetaMap --args ~/Images/Vacances`.

Les dossiers « paquets » de macOS (photothèque Photos, catalogues Lightroom, bibliothèques iMovie, applications) ne sont pas parcourus.

### Construire l'application

Prérequis, en plus de Node.js : [Rust](https://rustup.rs) et les outils en ligne de commande d'Apple (`xcode-select --install`). Xcode lui-même n'est pas nécessaire.

```bash
npm install
npm run app:build
```

L'application est créée dans `src-tauri/target/release/bundle/macos/MetaMap.app` : glissez-la dans le dossier Applications. Elle est signée localement mais pas notariée par Apple : sur un autre Mac, il faut l'ouvrir une première fois par clic droit, puis Ouvrir. La compilation occupe environ 2 Go dans `src-tauri/target`, que `cargo clean` (dans `src-tauri/`) libère.

`npm run app` lance l'application en mode développement, avec rechargement automatique de l'interface.

## Limites connues

- **Version web** : un navigateur ne peut pas garder l'accès à un dossier, il faut le rouvrir à chaque session (favoris, albums, corbeille et métadonnées déjà lues sont retrouvés automatiquement, car ils sont liés au chemin des fichiers). Elle ne supprime ni ne modifie jamais de fichier : la corbeille et la suppression définitive masquent seulement les éléments (on peut tout réafficher dans les Réglages). La conversion HEIC hors Safari est lente.
- **Application Mac** : les changements faits dans le Finder pendant que MetaMap est ouvert sont pris en compte au lancement suivant ou avec le bouton Actualiser de la page Dossiers.
- L'analyse des vidéos est plus lente que celle des photos.

## Démarrage

Prérequis : Node.js 20.19 ou plus récent.

```bash
npm install
npm run dev
```

L'application s'ouvre sur <http://localhost:3000>.

| Commande | Rôle |
| --- | --- |
| `npm run dev` | Serveur de développement |
| `npm run build` | Vérification des types puis compilation dans `dist/` |
| `npm run preview` | Sert la version compilée |
| `npm run typecheck` | Vérification TypeScript |
| `npm run lint` | ESLint |
| `npm test` | Tests unitaires (Vitest) |
| `npm run check` | Types, lint et tests |
| `npm run app` | Application Mac en mode développement |
| `npm run app:build` | Construit l'application Mac |

Le dossier `dist/` est un site statique : il peut être hébergé tel quel (Cloudflare Pages, Netlify, GitHub Pages…) ou ouvert avec `npm run preview`.

### Mesurer les performances

`scripts/bench/` chronomètre MetaMap sur une bibliothèque d'essai réaliste : import, premier écran de vignettes, défilement, sauts, tri, recherche, carte et ouverture d'une photo.

```bash
# 10 000 photos et vidéos (HEIC et JPEG d'iPhone, photos d'appareil, vidéos 1080p et 4K, captures)
python3 scripts/bench/generate_library.py /tmp/Photos-essai --count 10000

# Version web, dans Chromium ou WebKit (le moteur de Safari), sans fenêtre
npm run build && npx vite preview --port 4173 &
node scripts/bench/run-web.mjs /tmp/Photos-essai chromium web-chromium.jsonl

# Application Mac : premier import, puis réouverture (la fenêtre doit rester visible).
# « MetaMap Mesures » a son propre identifiant : ses données restent séparées de celles de MetaMap.
npm run bench:app:build
scripts/bench/run-app.sh app-import.jsonl /tmp/Photos-essai
scripts/bench/run-app.sh app-reouverture.jsonl

# Tableau comparatif
python3 scripts/bench/report.py Chromium=web-chromium.jsonl Mac=app-import.jsonl
```

Les fichiers de la bibliothèque d'essai sont des copies APFS de quelques modèles : 10 000 fichiers occupent environ 400 Mo sur le disque, mais 39 Go pour une sauvegarde ou une synchronisation. Gardez-la hors de Documents, du Bureau ou de tout dossier sauvegardé.

Le parcours (`src/bench/scenario.ts`) n'est chargé que sur demande : `?bench` dans l'adresse, ou la variable d'environnement `METAMAP_BENCH` pour l'application. Les mesures elles-mêmes (`src/lib/perf.ts`) sont toujours relevées en mémoire, à coût négligeable.

## Architecture

```
src/
├── App.tsx                 Composition des vues, sélection, actions
├── platform/desktop.ts     Fonctions propres à l'application Mac (dossiers, Corbeille, Finder, fichier de la bibliothèque…)
├── bench/scenario.ts       Parcours de mesure des performances (chargé sur demande)
├── hooks/
│   ├── useLibrary.ts       Bibliothèque : import en file d'attente, corbeille, favoris, albums
│   ├── useDisplayUrl.ts    Image affichable en taille réelle (conversion HEIC)
│   ├── useInView.ts        Observateur de visibilité partagé par les vignettes
│   └── useTheme.ts
├── lib/
│   ├── mediaFile.ts        Accès commun aux fichiers (navigateur ou disque du Mac)
│   ├── metadataCache.ts    Métadonnées déjà lues, gardées d'une session à l'autre (IndexedDB)
│   ├── metadata.ts         Lecture EXIF (exifr) et vidéo (MediaInfo, WebAssembly, deux analyses à la fois)
│   ├── metadataParsers.ts  Dates, coordonnées, orientation (fonctions pures, testées)
│   ├── imageSize.ts        Dimensions lues dans l'en-tête (JPEG, PNG, GIF, WebP, HEIC)
│   ├── thumbnails.ts       Miniatures : cache limité, file par ordre d'urgence, annulation
│   ├── taskQueue.ts        File de tâches à priorité, avec annulation (testée)
│   ├── galleryLayout.ts    Rangées de la galerie calculées d'avance (testées)
│   ├── fullscreen.ts       Plein écran : fenêtre de l'application ou page du navigateur
│   ├── library.ts          Filtres, recherche, tri, regroupement, plan d'import (testés)
│   ├── storage.ts          Données enregistrées : navigateur, ou fichier de l'application Mac ; format des sauvegardes (testé)
│   ├── geocode.ts          Noms de lieux (Nominatim) avec cache et file d'attente
│   ├── places.ts           Ville la plus proche hors ligne, lieux par pays et ville (testé)
│   ├── perf.ts             Mesures de durée (import, vignettes, affichage)
│   └── …
└── components/
    ├── Gallery.tsx, PlacesView.tsx, FoldersView.tsx, SettingsView.tsx
    ├── PlacesList.tsx      Liste des lieux par pays et par ville
    ├── GalleryTimeline.tsx Frise chronologique pour sauter d'un mois à l'autre
    ├── settings/           Éléments des réglages, sauvegardes
    ├── viewer/             Visionneuse, bande de vignettes, diaporama, zoom, panneau d'infos, retouche
    └── ui/                 Boutons, fenêtres de dialogue, menus, notifications

src-tauri/                  Application Mac (Rust)
├── src/files.rs            Lecture des dossiers, lecture partielle, Corbeille, écriture sans écrasement
├── src/thumbnails.rs       Vignettes (ImageIO, AVFoundation) servies à l'adresse thumb:// et gardées sur le disque
├── src/library.rs          Fichier de la bibliothèque : écriture sûre, copie quotidienne, reprise, export et import (testé)
├── src/menu.rs             Barre de menus en français
├── src/bench.rs            Journal de mesures (actif seulement avec METAMAP_BENCH)
├── tauri.conf.json         Fenêtre, règles de sécurité (CSP), paquet macOS
└── app-icon.svg            Dessin de l'icône (icônes générées avec `npx tauri icon`)
```

Les bibliothèques lourdes (conversion HEIC, analyse vidéo, carte, retouche) et la liste des villes sont chargées seulement quand on en a besoin.

### Noms de villes

`src/data/villes.tsv` (nom, pays, position, population de 31 700 villes) est tiré du fichier [cities15000](https://download.geonames.org/export/dump/) de [GeoNames](https://www.geonames.org/), sous licence [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Les quartiers et arrondissements en sont écartés. Pour le mettre à jour :

```bash
curl -fLO https://download.geonames.org/export/dump/cities15000.zip && unzip cities15000.zip
python3 -I scripts/places/build_cities.py cities15000.txt src/data/villes.tsv
```

## Historique

La première version a été générée avec Gemini dans Google AI Studio. La version 2 est une refonte complète : architecture modulaire, TypeScript strict, tests, correction des plantages (galerie au premier import, imports bloqués par une vidéo illisible, HEIC ignorés, thème automatique, corbeille qui ne se rafraîchissait pas) et nouvelle interface. Elle existe aussi en application Mac.
