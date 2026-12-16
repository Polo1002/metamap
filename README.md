# MetaMap

Galerie photo et vidéo **locale**, dans le navigateur : MetaMap lit un dossier de votre ordinateur, classe photos et vidéos par mois, les place sur une carte grâce à leurs coordonnées GPS et montre ce que contiennent leurs métadonnées (EXIF, QuickTime).

Vos fichiers ne sont jamais envoyés en ligne : ils sont lus par le navigateur, sur votre ordinateur.

## Fonctionnalités

- **Galerie** en rangées justifiées, groupée par mois (ou par appareil, par format selon le tri), avec chargement progressif des miniatures.
- **Formats** : JPEG, PNG, GIF, WebP, AVIF, HEIC/HEIF (photos d'iPhone, converties à la volée si le navigateur ne les lit pas), BMP, TIFF ; vidéos MP4, MOV, M4V, WebM, MKV, AVI, 3GP.
- **Carte des lieux** : épingles regroupées avec vignettes, liste des photos d'un lieu, nom du lieu (OpenStreetMap Nominatim, désactivable).
- **Visionneuse** : zoom à la molette ou au pavé tactile sous le curseur, déplacement, mini-carte, navigation au clavier, panneau d'informations (date, appareil, réglages, dimensions, lieu, toutes les métadonnées).
- **Retouche d'une copie** : recadrage (formats prédéfinis), rotation, luminosité, contraste, saturation ; la copie est téléchargée en JPEG avec les métadonnées de l'original. L'original n'est jamais modifié.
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

- Les photos et vidéos sont lues localement ; aucune n'est transmise.
- Les **fonds de carte** viennent d'OpenStreetMap (seules les coordonnées des tuiles affichées sont demandées).
- Le **nom des lieux** est demandé au service Nominatim d'OpenStreetMap avec des coordonnées arrondies (environ 100 m), seulement à l'ouverture d'un lieu. Ce réglage se désactive dans Réglages > Carte.
- Favoris, albums, corbeille, dossiers masqués et réglages sont enregistrés dans le stockage local du navigateur.

## Limites connues

- Un navigateur ne peut pas garder l'accès à un dossier : il faut le rouvrir à chaque session. Favoris, albums et corbeille sont retrouvés automatiquement, car ils sont liés au chemin des fichiers.
- MetaMap ne supprime ni ne modifie jamais les fichiers sur le disque : la corbeille et la suppression définitive masquent seulement les éléments (on peut tout réafficher dans les Réglages).
- La conversion HEIC hors Safari et l'analyse des vidéos sont plus lentes que pour les JPEG.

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

Le dossier `dist/` est un site statique : il peut être hébergé tel quel (Cloudflare Pages, Netlify, GitHub Pages…) ou ouvert avec `npm run preview`.

## Architecture

```
src/
├── App.tsx                 Composition des vues, sélection, actions
├── hooks/
│   ├── useLibrary.ts       Bibliothèque : import en file d'attente, corbeille, favoris, albums
│   ├── useDisplayUrl.ts    Image affichable en taille réelle (conversion HEIC)
│   ├── useInView.ts        Observateur de visibilité partagé par les vignettes
│   └── useTheme.ts
├── lib/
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
```

Les bibliothèques lourdes (conversion HEIC, analyse vidéo, carte, retouche) sont chargées seulement quand on en a besoin.

## Historique

La première version a été générée avec Gemini dans Google AI Studio. La version 2 est une refonte complète : architecture modulaire, TypeScript strict, tests, correction des plantages (galerie au premier import, imports bloqués par une vidéo illisible, HEIC ignorés, thème automatique, corbeille qui ne se rafraîchissait pas) et nouvelle interface.
