# MetaMap

Galerie photo et vidéo **locale** : MetaMap lit un dossier de votre ordinateur, classe photos et vidéos par mois, les place sur une carte grâce à leurs coordonnées GPS et montre ce que contiennent leurs métadonnées (EXIF, QuickTime).

MetaMap existe en deux versions, qui partagent la même interface :

- une **application Mac**, qui accède directement aux dossiers du disque (voir [Application Mac](#application-mac)) ;
- une **page web**, qui fonctionne dans n'importe quel navigateur récent, sans installation.

Vos fichiers ne sont jamais envoyés en ligne : ils sont lus sur votre ordinateur.

## Fonctionnalités

- **Galerie** en rangées justifiées, groupée par mois (ou par appareil, par format selon le tri), avec chargement progressif des miniatures.
- **Formats** : JPEG, PNG, GIF, WebP, AVIF, HEIC/HEIF (photos d'iPhone, converties à la volée si le navigateur ne les lit pas), BMP, TIFF ; vidéos MP4, MOV, M4V, WebM, MKV, AVI, 3GP.
- **Carte des lieux** : épingles regroupées avec vignettes, liste des photos d'un lieu, nom du lieu (OpenStreetMap Nominatim, désactivable).
- **Visionneuse** : zoom à la molette ou au pavé tactile sous le curseur, déplacement, mini-carte, navigation au clavier, panneau d'informations (date, appareil, réglages, dimensions, lieu, toutes les métadonnées).
- **Retouche d'une copie** : recadrage (formats prédéfinis), rotation, luminosité, contraste, saturation ; la copie est enregistrée en JPEG avec les métadonnées de l'original (à côté de l'original dans l'application Mac, dans les téléchargements dans la version web). L'original n'est jamais modifié.
- **Organisation** : favoris, albums, corbeille avec annulation, recherche sans accents sur plusieurs mots (nom, dossier, mois, appareil, réglages, format, dimensions), sélection multiple (Maj+clic pour une plage).
- **Dossiers** : arborescence avec masquage des sous-dossiers ; rouvrir un dossier ne relit que les fichiers ajoutés ou modifiés.
- **Pictogrammes de contrôle** : résolution (8K, moins de 4K), lieu manquant, métadonnées pauvres.
- Glisser-déposer de dossiers, thème clair, sombre ou automatique, navigation personnalisable, interface utilisable au clavier et sur mobile.

### Raccourcis clavier

| Touche | Action |
| --- | --- |
| `/` | Rechercher |
| `Ctrl`/`Cmd` + `A` | Tout sélectionner |
| `Échap` | Quitter la sélection, fermer la visionneuse |
| `←` `→` | Élément précédent ou suivant |
| `I` | Panneau d'informations |
| `F` | Ajouter ou retirer des favoris |
| `Suppr` | Mettre à la corbeille |
| `+` `-` `0` | Zoomer, dézoomer, vue entière |

## Confidentialité

- Les photos et vidéos sont lues localement ; aucune n'est transmise. L'application Mac ne peut lire que les dossiers que vous avez ouverts vous-même.
- Les **fonds de carte** viennent d'OpenStreetMap (seules les coordonnées des tuiles affichées sont demandées).
- Le **nom des lieux** est demandé au service Nominatim d'OpenStreetMap avec des coordonnées arrondies (environ 100 m), seulement à l'ouverture d'un lieu. Ce réglage se désactive dans Réglages > Carte.
- Favoris, albums, corbeille, dossiers masqués et réglages sont enregistrés localement (stockage du navigateur, ou de l'application sur Mac). Les métadonnées déjà lues sont gardées pour accélérer les ouvertures suivantes.

## Application Mac

L'application Mac (macOS 13 ou plus récent) est construite avec [Tauri](https://tauri.app) : elle affiche la même interface dans le moteur de Safari, et une petite partie en Rust (`src-tauri/`) lui donne accès au disque. Par rapport à la page web :

- **Dossiers mémorisés** : les dossiers ajoutés sont rouverts à chaque lancement ; seuls les fichiers nouveaux ou modifiés sont relus. Un dossier introuvable (disque débranché) est signalé dans la page Dossiers.
- **Vraie Corbeille** : vider la corbeille de MetaMap met les fichiers dans la Corbeille du Mac, d'où on peut les récupérer depuis le Finder.
- **Retouches enregistrées à côté de l'original**, sans jamais écraser un fichier existant.
- **Vignettes fabriquées par macOS** (ImageIO pour les photos, AVFoundation pour les vidéos), bien plus rapides, et gardées sur le disque dans `~/Library/Caches/com.polo1002.metamap/thumbnails` (1 Go au plus ; effaçables depuis les Réglages).
- **Photos HEIC affichées directement**, sans conversion.
- **Afficher dans le Finder** et **Copier dans un dossier** remplacent le téléchargement.
- Menus en français, avec **Fichier > Ajouter un dossier…** (⌘O) et **Actualiser les dossiers** (⌘R).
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

## Architecture

```
src/
├── App.tsx                 Composition des vues, sélection, actions
├── platform/desktop.ts     Fonctions propres à l'application Mac (dossiers, Corbeille, Finder…)
├── hooks/
│   ├── useLibrary.ts       Bibliothèque : import en file d'attente, corbeille, favoris, albums
│   ├── useDisplayUrl.ts    Image affichable en taille réelle (conversion HEIC)
│   ├── useInView.ts        Observateur de visibilité partagé par les vignettes
│   └── useTheme.ts
├── lib/
│   ├── mediaFile.ts        Accès commun aux fichiers (navigateur ou disque du Mac)
│   ├── metadataCache.ts    Métadonnées déjà lues, gardées d'une session à l'autre (IndexedDB)
│   ├── metadata.ts         Lecture EXIF (exifr) et vidéo (MediaInfo, WebAssembly)
│   ├── metadataParsers.ts  Dates, coordonnées, orientation (fonctions pures, testées)
│   ├── imageSize.ts        Dimensions lues dans l'en-tête (JPEG, PNG, GIF, WebP, HEIC)
│   ├── thumbnails.ts       Miniatures : cache limité, tâches en parallèle plafonnées
│   ├── library.ts          Filtres, recherche, tri, regroupement, plan d'import (testés)
│   ├── geocode.ts          Noms de lieux (Nominatim) avec cache et file d'attente
│   └── …
└── components/
    ├── Gallery.tsx, PlacesView.tsx, FoldersView.tsx, SettingsView.tsx
    ├── viewer/             Visionneuse, zoom, panneau d'infos, retouche
    └── ui/                 Boutons, fenêtres de dialogue, menus, notifications

src-tauri/                  Application Mac (Rust)
├── src/files.rs            Lecture des dossiers, lecture partielle, Corbeille, écriture sans écrasement
├── src/thumbnails.rs       Vignettes (ImageIO, AVFoundation) servies à l'adresse thumb:// et gardées sur le disque
├── src/menu.rs             Barre de menus en français
├── tauri.conf.json         Fenêtre, règles de sécurité (CSP), paquet macOS
└── app-icon.svg            Dessin de l'icône (icônes générées avec `npx tauri icon`)
```

Les bibliothèques lourdes (conversion HEIC, analyse vidéo, carte, retouche) sont chargées seulement quand on en a besoin.

## Historique

La première version a été générée avec Gemini dans Google AI Studio. La version 2 est une refonte complète : architecture modulaire, TypeScript strict, tests, correction des plantages (galerie au premier import, imports bloqués par une vidéo illisible, HEIC ignorés, thème automatique, corbeille qui ne se rafraîchissait pas) et nouvelle interface. Elle existe aussi en application Mac.
