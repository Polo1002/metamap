# MetaMap

Galerie photo et vidéo **locale** : MetaMap lit un dossier de votre ordinateur, classe photos et vidéos par mois, les place sur une carte grâce à leurs coordonnées GPS et montre ce que contiennent leurs métadonnées (EXIF, QuickTime).

MetaMap existe en deux versions, qui partagent la même interface :

- une **application Mac**, qui accède directement aux dossiers du disque (voir [Application Mac](#application-mac)) ;
- une **page web**, qui fonctionne dans n'importe quel navigateur récent, sans installation.

Vos fichiers ne sont jamais envoyés en ligne : ils sont lus sur votre ordinateur.

## Essayer MetaMap

- **Dans le navigateur, sans rien installer** : <https://polo1002.github.io/metamap/>. Choisissez un dossier de photos : il est lu sur votre ordinateur, rien n'est envoyé.
- **Sur Mac** (macOS 13 ou plus récent, Apple Silicon ou Intel) : téléchargez `MetaMap_…_universal.dmg` dans la [dernière publication](https://github.com/Polo1002/metamap/releases/latest), ouvrez-le et glissez MetaMap dans le dossier Applications. La première fois, macOS demande votre accord : voir [Première ouverture sur Mac](#première-ouverture-sur-mac).

MetaMap est gratuite et open source, sous [licence MIT](LICENSE).

## Aide et nouvelles

- **Une question** : [Questions et aide](https://github.com/Polo1002/metamap/discussions/categories/questions-et-aide), dans les Discussions.
- **Un problème** : [signalez-le](https://github.com/Polo1002/metamap/issues/new?template=probleme.yml) avec le formulaire.
- **Une idée** : [Idées](https://github.com/Polo1002/metamap/discussions/categories/id%C3%A9es), dans les Discussions.
- **Les nouvelles versions et l'entraide** : le [serveur Discord MetaMap](https://discord.gg/DbfNd65EPA). Sur GitHub, « Watch > Custom > Releases » prévient aussi par e-mail à chaque version.

Ces liens sont aussi dans MetaMap : menu Aide de l'application Mac, et Réglages > Aide et nouvelles.

## Fonctionnalités

- **Galerie** en rangées justifiées, groupée par mois (ou par appareil, par format selon le tri). Taille des vignettes réglable (curseur, ⌘+ et ⌘−, pincement du pavé tactile). Le mois en cours reste affiché en haut pendant le défilement, chaque mois se sélectionne d'un clic, et une frise chronologique à droite permet de sauter d'une année ou d'un mois à l'autre. Seules les rangées proches de l'écran existent dans la page : défilement, tri et recherche restent instantanés avec des dizaines de milliers de photos. Les miniatures à l'écran passent en premier, celles qu'on a dépassées sont abandonnées.
- **Import progressif** : les photos d'un nouveau dossier s'affichent au fur et à mesure de la lecture, les plus récentes d'abord.
- **Formats** : JPEG, PNG, GIF, WebP, AVIF, HEIC/HEIF (photos d'iPhone, converties à la volée si le navigateur ne les lit pas), BMP, TIFF ; vidéos MP4, MOV, M4V, WebM, MKV, AVI, 3GP.
- **Carte des lieux** : épingles regroupées avec vignettes, liste des lieux par pays puis par ville (filtrable), photos d'un lieu ou de toute la zone affichée (elle suit la carte), à côté de la carte ou en grand à sa place, rangées par mois. Le nom de la ville est trouvé sans connexion parmi 31 700 villes (GeoNames) ; un nom plus précis peut être demandé à OpenStreetMap Nominatim (désactivable).
- **Visionneuse** : bande de vignettes en bas, diaporama (4 secondes par photo, les vidéos jusqu'au bout), plein écran, zoom à la molette ou au pavé tactile sous le curseur, déplacement, mini-carte, navigation au clavier, panneau d'informations (date, appareil, objectif, réglages, cadence et codec des vidéos, dimensions, lieu, toutes les métadonnées).
- **Retouche d'une copie** : recadrage (formats prédéfinis), rotation, luminosité, contraste, saturation ; la copie est enregistrée en JPEG (à côté de l'original dans l'application Mac, dans les téléchargements dans la version web). Elle garde les métadonnées de l'original, qu'il soit en JPEG, HEIC, AVIF, PNG ou WebP : bloc EXIF complet (date, appareil, réglages, position), légende et mots-clés. Ce qui décrivait l'ancienne image (dimensions, miniature intégrée, partie filmée) est mis à jour ou retiré. L'original n'est jamais modifié.
- **Organisation** : favoris, albums, corbeille, recherche sans accents sur plusieurs mots (nom, dossier, mois, appareil, réglages, format, dimensions), sélection multiple (Maj+clic pour une plage, ou rectangle tracé depuis un espace vide).
- **Favoris, albums et lieux ajoutés suivent les fichiers** déplacés ou renommés hors de MetaMap, même quand elle est fermée : chaque fichier rangé a une empreinte (SHA-256 de sa taille et de trois morceaux d'un mégaoctet, ou de tout son contenu jusqu'à 4 Mo), et ceux qui ne sont plus à leur place sont cherchés dans les dossiers ouverts à la lecture suivante. Rien ne tourne en arrière-plan.
- **Filtres rapides** au-dessus de la galerie : photos ou vidéos, favoris, avec ou sans lieu, appareil. Chaque filtre affiche son nombre d'éléments.
- **Clic droit** sur une photo ou la sélection (ou `Maj`+`F10` au clavier) : ouvrir, favoris, ajouter à un album, afficher dans le Finder, copier, exporter les informations, corbeille.
- **Glisser des photos** vers un album, « Nouvel album », les favoris ou la corbeille dans la barre latérale.
- **Annuler partout (⌘Z)** : corbeille, restauration, favoris, albums (ajout, retrait, création, renommage, suppression), dossiers masqués ou retirés. Les 50 dernières actions se défont une à une.
- **Palette de commandes (⌘K)** : aller à une vue ou un album, trier, changer le thème ou la taille des vignettes, exporter, ouvrir un fichier par son nom. `?` affiche l'aide des raccourcis.
- **Export des informations** en CSV (tableur Excel ou Numbers en français) : nom, dossier, date, appareil, objectif, réglages, dimensions, durée, codec, coordonnées, ville, lieu ajouté à la main, taille, favori, albums.
- **Lieu ajouté à la main** pour une photo sans GPS (appareil photo, scan) ou au GPS faux : sur la carte, par une ville de la liste hors ligne, ou comme une photo prise peu avant ou après (MetaMap la propose). Le lieu est gardé dans MetaMap, le fichier n'est pas modifié. Depuis le panneau d'informations ou le clic droit, pour une ou plusieurs photos.
- **Ménage** : un onglet pour faire de la place, par sorte de fichiers. Doublons, photos et vidéos floues (trois niveaux de sévérité), fichiers de plus de 100 Mo, vidéos de moins de deux secondes, très petites images, reçus et papiers. Rien n'est coché d'avance ; « Garder » retire une photo de la liste pour de bon.
  - *Fichiers illisibles* : vides, abîmés ou d'un format que macOS ne connaît pas. Ils ne s'affichent que là, et cette page n'existe que s'il y en a ; « Réessayer » les fait relire.
  - *Le flou est une mesure, pas un jugement* : un ciel ou un mur lisse peut se retrouver dans la liste, et une vidéo est jugée sur une seule image. Les photos floues, les papiers et les fichiers abîmés viennent de l'analyse des photos, donc de l'application Mac seulement.
- **Activité** : un panneau montre chaque travail en cours (lecture, analyse, doublons, copie, rangement) avec sa vitesse, son temps restant, ses nombres et ses courbes. La file d'attente des dossiers s'y réordonne pendant la lecture, et l'ordre de l'analyse aussi. Sur batterie, l'analyse attend ; « Analyser maintenant » la lance quand même. Un dossier est lu à la fois par disque, et jusqu'à trois disques différents avancent ensemble.
- **Doublons** (dans Ménage) : les fichiers identiques octet pour octet (même photo enregistrée plusieurs fois, sous un autre nom ou dans un autre dossier). Les groupes s'affichent pendant la recherche, qu'on peut arrêter puis reprendre.
  - *La copie gardée* est celle qui a ses fichiers d'informations (`.xmp`, `.aae`, `.json`), puis celle du dossier le plus parlant (`20190420_Bruges` plutôt que `DCIM`), l'original plutôt que « (1) », la moins enfouie. On peut en choisir une autre.
  - *Dossiers prioritaires et dossiers exclus* : la copie d'un dossier prioritaire est toujours celle qu'on garde, avec les informations des autres ; un dossier exclu n'est jamais comparé et ses fichiers ne bougent pas.
  - *Elle reprend ce que les autres ont en plus* : favori, albums, lieu ajouté et, dans l'application Mac, étiquettes et commentaires du Finder, et la plus ancienne date de fichier plausible (ni 1er janvier 1980, ni date d'avant la prise de vue). Son contenu n'est jamais modifié.
  - *Ce qui se contredit est mis à part* (lieux ajoutés différents, étiquettes différentes, fichiers d'informations différents) : ces groupes sont signalés et ne partent pas avec « Mettre les copies en trop à la corbeille ».
  - *Sans risque* : avant toute mise à la corbeille, l'application Mac vérifie que chaque fichier n'a pas changé et compare en entier ceux de plus de 4 Mo. ⌘Z remet tout en place, dates et étiquettes comprises. Chaque disque est comparé à part : une copie gardée sur un autre disque sert peut-être de sauvegarde, elle n'est jamais proposée.
- **Barre d'état** : nombre d'éléments, photos et vidéos, poids total, et résumé de la sélection, des filtres ou de la recherche.
- **Dossiers** : arborescence avec masquage des sous-dossiers ; rouvrir un dossier ne relit que les fichiers ajoutés ou modifiés. Dans l'application Mac, les dossiers sont **suivis en direct** : une photo ajoutée, renommée ou supprimée dans le Finder apparaît ou disparaît aussitôt.
- **Pictogrammes de contrôle** : résolution (8K, moins de 4K), lieu manquant, métadonnées pauvres ; affichés au survol, ou en permanence (Réglages).
- **Sauvegarde** : favoris, albums, corbeille et réglages s'exportent dans un fichier et s'importent (Réglages > Données) ; l'application Mac garde en plus une copie par jour.
- Glisser-déposer de dossiers, thème clair, sombre ou automatique, onglets de la barre latérale à glisser dans l'ordre voulu ou à masquer (Réglages), interface utilisable au clavier et sur mobile.

### Raccourcis clavier

| Touche | Action |
| --- | --- |
| `Ctrl`/`Cmd` + `K` | Palette de commandes |
| `?` | Aide des raccourcis |
| `Ctrl`/`Cmd` + `Z` | Annuler la dernière action (aussi dans la visionneuse) |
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
| Clic droit, `Maj` + `F10` | Actions sur la photo ou la sélection |
| Glisser depuis un espace vide | Sélection au rectangle (`Maj` ou `Cmd` pour ajouter à la sélection) |

## Confidentialité

- Les photos et vidéos sont lues localement ; aucune n'est transmise. L'application Mac ne peut lire que les dossiers que vous avez ouverts vous-même.
- Les **fonds de carte** viennent d'OpenStreetMap (seules les coordonnées des tuiles affichées sont demandées).
- Le **nom de la ville** (liste des lieux, panneau d'informations) est trouvé sur l'ordinateur, sans connexion. Un nom plus précis (rue, quartier) est demandé au service Nominatim d'OpenStreetMap avec des coordonnées arrondies (environ 100 m), seulement à l'ouverture d'un lieu ; ce réglage se désactive dans Réglages > Carte.
- **Analyse des photos** (application Mac) : ce que montre une photo, le texte et les codes qu'on y lit, la présence de visages (sans savoir de qui) sont trouvés par macOS sur l'ordinateur, sans connexion. Les résultats restent dans un fichier de l'application, à part des sauvegardes et des exports ; un bouton des Réglages les efface.
- Favoris, albums, corbeille, dossiers masqués et réglages sont enregistrés localement : dans le stockage du navigateur pour la version web, dans un fichier de l'application sur Mac. Les métadonnées déjà lues sont gardées pour accélérer les ouvertures suivantes.
- **Version web** : les vignettes sont fabriquées hors de la page (Web Workers), sans saccade pendant le défilement, et gardées dans le navigateur d'une visite à l'autre (12 000 au plus, effaçables depuis les Réglages). Quand la page est calme, celles qui manquent sont préparées en arrière-plan.

## Application Mac

L'application Mac (macOS 13 ou plus récent) est construite avec [Tauri](https://tauri.app) : elle affiche la même interface dans le moteur de Safari, et une petite partie en Rust (`src-tauri/`) lui donne accès au disque. Par rapport à la page web :

- **Dossiers mémorisés** : les dossiers ajoutés sont rouverts à chaque lancement ; seuls les fichiers nouveaux ou modifiés sont relus. Un dossier qui ne peut pas être lu est signalé dans la page Dossiers, avec la raison (disque débranché, accès refusé par macOS, erreur de lecture).
- **Disques débranchés sans dégât** : si un disque part pendant la lecture, la bibliothèque reste inchangée. Des fichiers devenus illisibles ne sont jamais pris pour des fichiers supprimés, et les photos connues d'un sous-dossier illisible restent affichées.
- **Données dans un fichier, avec sauvegardes** : favoris, albums, corbeille, dossiers et réglages sont enregistrés à chaque changement dans `~/Library/Application Support/com.polo1002.metamap/bibliotheque.json`, sans jamais laisser de fichier à moitié écrit. Avant le premier changement de chaque journée, l'état précédent est copié dans `sauvegardes/` (14 jours gardés) ; Réglages > Données permet de restaurer une copie, d'exporter ou d'importer une sauvegarde. Un fichier abîmé est mis de côté et la dernière copie lisible reprise. Au premier lancement de cette version, les données de l'ancien stockage y sont reprises (sans être effacées).
- **Vraie Corbeille** : vider la corbeille de MetaMap met les fichiers dans la Corbeille du Mac, d'où on peut les récupérer depuis le Finder. Chaque fichier est vérifié juste avant (même taille, même date) : si une autre carte du même nom a pris sa place, ou s'il a changé, il reste où il est.
- **Retouches enregistrées à côté de l'original**, sans jamais écraser un fichier existant.
- **Rangement en vrais dossiers** (page Dossiers, « Ranger… ») : les photos et vidéos d'un dossier sont réparties sur le disque par année, par mois, puis par jour et par lieu : `2026/2026-07/2026-07-14 Lyon/`. Un jour a son dossier à partir de 6 photos ; les autres restent dans celui du mois. On peut aussi s'arrêter aux mois, `2026/2026-07/`. Ces noms se lisent sur Mac, Windows et NAS, et les noms des fichiers ne changent pas.
  - *Seulement les dossiers réservés aux photos* : un dossier qui contient autre chose (document, projet, photothèque, carte d'appareil photo) n'est pas rangé ; MetaMap dit pourquoi et propose les sous-dossiers qui peuvent l'être. Les dossiers que vous avez nommés restent tels quels, sauf si vous les choisissez ; ceux qui portent déjà une date et un nom (`20190420_Bruges`) ne sont pas proposés.
  - *Une journée, un dossier* : une journée passée dans plusieurs villes ou plusieurs pays n'est pas coupée ; son dossier porte le nom de la ville principale, et d'une deuxième si elle compte pour au moins 30 % des photos situées (`2026-07-15 Londres et Paris`). Des photos ajoutées plus tard rejoignent le dossier de ce jour, même renommé, ou placé directement dans l'année. Une vidéo, dont la date est enregistrée en heure universelle, est rangée au jour du lieu où elle a été filmée.
  - *Aperçu avant tout déplacement*, avec les noms de dossiers modifiables et la liste de ce qui reste en place : fichiers sans date sûre, ou dont le nom est déjà pris à l'arrivée.
  - *Fichiers liés déplacés ensemble* : photo brute et JPEG, Live Photo, retouches (`.xmp`, `.aae`), vidéo de drone et `.srt`, informations de Google Photos (`.json`).
  - *Sans risque* : aucun fichier n'est remplacé, copié ni supprimé, et un journal écrit avant le premier déplacement permet de tout remettre en place, même après avoir quitté MetaMap. Favoris, albums, corbeille et lieux ajoutés suivent les fichiers, y compris si l'application s'arrête en plein rangement.
- **Lecture rapide** : les informations des photos (ImageIO) et des vidéos (structure MP4 / QuickTime lue en Rust) sont lues par l'application, sur plusieurs cœurs, 64 fichiers à la fois : 10 000 fichiers en 2,5 s au lieu de 9,5 s. La lecture dans la page (exifr, MediaInfo) ne sert plus que pour les autres formats (MKV, AVI, WebM…).
- **Lecture qui reprend** : pendant une longue lecture, ce qui est lu est gardé toutes les 5 secondes. Arrêtée, ou interrompue par la fermeture de l'application, elle repart de là où elle en était. Le temps restant est affiché, et les nouvelles photos apparaissent au fur et à mesure, même si le dossier en contient d'autres déjà ouverts. La première lecture d'un disque dur reste longue (quelques dizaines de fichiers par seconde) ; les suivantes ne relisent que ce qui a changé.
- **Vignettes fabriquées par macOS** (ImageIO pour les photos, AVFoundation pour les vidéos), bien plus rapides, et gardées sur le disque dans `~/Library/Caches/com.polo1002.metamap/thumbnails` (1 Go au plus ; effaçables depuis les Réglages).
- **Vignettes préparées à l'avance** : sur secteur, celles de toute la bibliothèque sont fabriquées en arrière-plan (vue affichée d'abord, puis de la plus récente à la plus ancienne), en basse priorité et seulement quand l'écran ne demande rien. Pause sur batterie, en mode économie d'énergie, et avant de dépasser la place prévue. L'avancement est affiché dans les Réglages.
- **Analyse des photos en arrière-plan** : contenu, texte, codes QR, visages, netteté, note de beauté (macOS 15 ou plus) et empreinte de ressemblance, avec les outils de macOS (Vision). Elle sert à la recherche, à la page Explorer et à l'onglet Ménage ; les photos semblables sont à venir.
  - La photo n'est ouverte qu'une fois pour sa vignette et son analyse, et seulement lue. Environ 70 ms par photo sur un Mac M3.
  - Mêmes règles que les vignettes : sur secteur, en basse priorité, quand l'écran ne demande rien. Les Réglages permettent de la mettre en pause, de choisir sa vitesse, de la laisser continuer sur batterie, de ne pas lire le texte (environ deux fois plus rapide) ou de laisser les vidéos de côté, d'écarter des dossiers et de tout effacer.
  - Sur un disque lent (disque dur, NAS), les fichiers suivants sont lus d'avance pendant que l'analyse travaille sur les précédents.
  - Les résultats sont gardés dans `~/Library/Application Support/com.polo1002.metamap/analyse.sqlite` : seules les photos nouvelles ou modifiées sont analysées ensuite. Une photo déplacée, renommée ou copiée garde la sienne ; une photo effacée du disque est oubliée.
  - Au premier lancement d'une version, macOS prépare sa lecture du texte pendant une demi-minute environ, avant la première photo. MetaMap se relance un instant sans fenêtre pour cela : sinon, macOS 27 ne lit aucun texte jusqu'à la fermeture de l'application.
  - Les fichiers d'iCloud ou de Google Drive qui ne sont pas téléchargés sur le Mac sont laissés de côté.
- **Recherche dans les photos** : « plage », « chien », « feu d'artifice », mais aussi un mot écrit sur un panneau, un ticket ou une capture d'écran, seul ou avec le reste (« chien plage juillet 2023 »).
  - Les 1 303 contenus que macOS reconnaît sont traduits en français (`src/data/contenus.tsv`), avec leurs synonymes. Pluriels, accents et mots de liaison ne comptent pas ; « chat » ne trouve pas « château ».
  - Le panneau d'informations montre ce qui a été reconnu (un clic le recherche), le texte lu et le contenu des codes QR, à copier.
- **Page Explorer** : des collections qui se remplissent toutes seules (plage et mer, montagne, chiens, repas, portraits, documents, tickets, QR codes…), dès trois photos. Seuls les contenus les plus sûrs y entrent.
- **Photos HEIC affichées directement**, sans conversion.
- **Afficher dans le Finder** et **Copier dans un dossier** remplacent le téléchargement.
- **Copie vérifiée** vers un dossier, un disque ou une clé :
  - la place est vérifiée avant de commencer ; s'il en manque, rien n'est copié ;
  - chaque copie est relue sur le disque d'arrivée et comparée à l'original (SHA-256) avant de prendre son nom ; sur un même disque APFS, le Mac duplique le fichier sans rien réécrire ;
  - dates de création et de modification, étiquettes et commentaires du Finder sont repris, et les fichiers d'informations (`.xmp`, `.aae`, `.json` de Google Photos) partent avec leur photo ;
  - rien n'est remplacé : un fichier identique déjà présent est laissé, un autre du même nom donne « IMG_1 2.JPG » ;
  - la copie s'arrête à tout moment ; un disque débranché ne laisse pas de copie incomplète sous le nom d'une photo.
- Menus en français, avec **Fichier > Ajouter un dossier…** (⌘O), **Actualiser les dossiers** (⌘R), **Édition > Annuler** (⌘Z, qui défait la dernière action ou la saisie dans un champ), **Présentation > Agrandir / Réduire les vignettes** (⌘+ et ⌘−) et **Aide > Palette de commandes** (⌘K) et **Raccourcis clavier**.
- Glisser-déposer de dossiers depuis le Finder ; un dossier peut aussi être passé au lancement : `open -a MetaMap --args ~/Images/Vacances`.

Les dossiers « paquets » de macOS (photothèque Photos, catalogues Lightroom, bibliothèques iMovie, applications) ne sont pas parcourus. Le dossier Bibliothèque (`Library`), où les applications gardent leurs fichiers, et les dossiers de MetaMap elle-même ne le sont pas non plus : on peut suivre tout son dossier personnel. iCloud Drive et Google Drive se trouvent dans Bibliothèque : ajoutez-les à part, ils sont alors suivis comme les autres.

### Première ouverture sur Mac

MetaMap est signée sur la machine qui la construit, mais pas enregistrée auprès d'Apple : l'enregistrement (certificat de développeur et notarisation) est payant, et MetaMap est gratuite. La première fois, macOS bloque donc son ouverture :

1. Ouvrez MetaMap. Un message dit qu'Apple ne peut pas vérifier l'app : cliquez sur **Terminé** (pas sur « Placer dans la corbeille »).
2. Ouvrez **Réglages Système > Confidentialité et sécurité**, descendez jusqu'à la partie « Sécurité » et cliquez sur **Ouvrir quand même** à côté de MetaMap.
3. Confirmez avec votre mot de passe ou Touch ID, puis cliquez encore sur **Ouvrir quand même**.

Ensuite, MetaMap s'ouvre normalement. Une nouvelle version téléchargée demandera de nouveau cet accord. Ceux qui préfèrent le Terminal peuvent retirer la marque « téléchargé d'Internet » à la place des étapes 1 à 3 :

```bash
xattr -dr com.apple.quarantine /Applications/MetaMap.app
```

### Construire l'application

Prérequis, en plus de Node.js : [Rust](https://rustup.rs) et les outils en ligne de commande d'Apple (`xcode-select --install`). Xcode lui-même n'est pas nécessaire.

```bash
npm install
npm run app:build
```

L'application est créée dans `src-tauri/target/release/bundle/macos/MetaMap.app` : glissez-la dans le dossier Applications. Construite sur votre Mac, elle s'ouvre sans confirmation ; copiée sur un autre Mac, voir [Première ouverture sur Mac](#première-ouverture-sur-mac). La compilation occupe environ 2 Go dans `src-tauri/target`, que `cargo clean` (dans `src-tauri/`) libère.

`npm run app` lance l'application en mode développement, avec rechargement automatique de l'interface.

## Limites connues

- **Version web** : un navigateur ne peut pas garder l'accès à un dossier, il faut le rouvrir à chaque session (favoris, albums, corbeille et métadonnées déjà lues sont retrouvés automatiquement, car ils sont liés au chemin des fichiers). Elle ne supprime ni ne modifie jamais de fichier : la corbeille et la suppression définitive masquent seulement les éléments (on peut tout réafficher dans les Réglages). La conversion HEIC hors Safari est lente.
- **Application Mac** : un disque débranché puis rebranché pendant que MetaMap est ouvert n'est relu qu'avec le bouton Actualiser de la page Dossiers (ou au lancement suivant). Deux cartes du même nom qui contiennent les mêmes noms de fichiers partagent leurs favoris, albums et lieux ajoutés ; la corbeille, elle, les distingue.
- **Fichiers déplacés hors de MetaMap** : un fichier à la fois modifié et déplacé pendant que MetaMap était fermée n'est pas reconnu, ni un fichier déplacé vers un dossier qui n'est pas ouvert dans MetaMap (il l'est dès que ce dossier est ajouté). Un fichier d'un disque débranché n'est jamais cherché ailleurs.
- **Copie** : une clé en FAT32 arrondit les dates à 2 secondes et refuse les fichiers de plus de 4 Go. Un lieu ajouté à la main reste dans MetaMap : il n'est pas écrit dans les fichiers copiés.
- **Recherche dans les photos** : macOS se trompe parfois, et ne connaît que des sujets courants ; il ne reconnaît ni les personnes, ni un objet précis. Une photo pas encore analysée se trouve seulement par son nom, sa date, son lieu ou son appareil. D'une vidéo, une seule image est regardée.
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
| `npm run e2e` | Essai de bout en bout de la version compilée dans un vrai navigateur (après `npm run build`) |
| `npm run app` | Application Mac en mode développement |
| `npm run app:build` | Construit l'application Mac |

Le dossier `dist/` est un site statique : il peut être hébergé tel quel (Cloudflare Pages, Netlify, GitHub Pages…) ou ouvert avec `npm run preview`. Pour le servir dans un sous-dossier, compilez avec ce sous-dossier : `npx vite build --base /metamap/`.

### Essai de bout en bout

`e2e/parcours.test.mjs` fabrique une petite bibliothèque (photos avec date, appareil et lieu dans les EXIF, une capture d'écran, une copie exacte) puis parcourt la version compilée comme un utilisateur : import, filtres, lieu ajouté puis annulé avec ⌘Z, favoris et nouvel album, favori qui suit une photo renommée, retouche qui garde ses métadonnées, doublons, palette de commandes, export CSV, sans aucune erreur dans la page. Il tourne dans la CI à chaque envoi (Chromium) ; `E2E_BROWSER=webkit npm run e2e` l'essaie dans le moteur de Safari, `E2E_CAPTURES=<dossier>` enregistre une capture de chaque étape, et `E2E_BASE=/metamap/` sert la page dans un sous-dossier, comme GitHub Pages (après `npx vite build --base /metamap/`).

`e2e/rangement.test.mjs` essaie ce qui n'existe que dans l'application Mac (rangement, lecture arrêtée puis reprise, fichiers déplacés dans le Finder, copie, onglet Ménage, panneau Activité, réglages de l'analyse) : la page reçoit un faux Mac, avec un petit disque en mémoire. Les vrais déplacements sont vérifiés par `cargo test --lib organize`, les vraies copies par `cargo test --lib copy` ; `METAMAP_VOLUME=<disque d'essai> cargo test --lib autre_disque -- --ignored` les essaie sur un autre format de disque.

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

## Publication

Tout se fait avec les outils gratuits de GitHub.

- **Version web** : à chaque envoi sur `main`, [`.github/workflows/pages.yml`](.github/workflows/pages.yml) la compile pour le sous-dossier `/metamap/` et la publie sur GitHub Pages. GitHub Pages n'est gratuit que pour un dépôt public ; il faut aussi choisir une fois Settings > Pages > Build and deployment > Source : « GitHub Actions ».
- **Application Mac** : changez le numéro de version dans `package.json`, `src-tauri/tauri.conf.json` et `src-tauri/Cargo.toml` (puis `cargo check` dans `src-tauri/` pour mettre `Cargo.lock` à jour), envoyez ces changements sur `main`, puis l'étiquette de version :

  ```bash
  git tag v2.0.0
  git push origin v2.0.0
  ```

  [`.github/workflows/release.yml`](.github/workflows/release.yml) construit alors l'application pour Apple Silicon et Intel, et prépare une publication en brouillon dans Releases, avec l'image disque et le texte de [`.github/release-notes.md`](.github/release-notes.md) suivi de la liste des changements. Relisez-la, puis publiez-la (Edit > Publish release). Si GitHub n'a pas de machine Mac Apple Silicon libre (le travail est abandonné au bout de 15 minutes d'attente), relancez la construction sur ses Mac Intel, qui construisent aussi pour Apple Silicon : `gh workflow run release.yml -f tag=v2.0.0 -f machine=macos-15-intel`. Les machines macOS de GitHub sont gratuites pour un dépôt public ; pour un dépôt privé, elles décomptent dix fois leur durée du quota gratuit mensuel.

## Architecture

```
src/
├── App.tsx                 Composition des vues
├── app/commands.tsx        Commandes de la palette (testées)
├── platform/desktop.ts     Fonctions propres à l'application Mac (dossiers, Corbeille, Finder, fichier de la bibliothèque…)
├── bench/scenario.ts       Parcours de mesure des performances (chargé sur demande)
├── workers/thumbnail.worker.ts  Vignette d'une photo fabriquée hors de la page (web)
├── hooks/
│   ├── useLibrary.ts       Bibliothèque : import en file d'attente, dossiers suivis en direct
│   ├── library/            Favoris, corbeille, albums et lieux ajoutés (useCollections), pile d'annulation ⌘Z (useUndoStack), rangement en dossiers (useOrganizer), fichiers déplacés à retrouver (useFileTracking), doublons à réunir (useDuplicates)
│   ├── useViewData.ts      Éléments de la vue : filtres, recherche, tri, regroupement, nombres
│   ├── useContentSearch.ts Recherche complétée par ce que l'analyse a vu et lu (Mac)
│   ├── useAutoCollections.ts  Collections de la page Explorer, tenues à jour (Mac)
│   ├── useSelection.ts     Sélection (clic, Maj, mois, rectangle)
│   ├── useItemActions.ts   Actions sur des éléments : albums, corbeille, export, copie
│   ├── useDuplicateSearch.ts  Recherche des doublons, gardée d'une page à l'autre, arrêt et reprise
│   ├── useCleanup.ts       Fichiers de l'onglet Ménage : flous, lourds, papiers, illisibles
│   ├── useCopy.ts          Copie vérifiée vers un dossier : avancement et bilan (Mac)
│   ├── useAppShortcuts.ts  Raccourcis clavier et commandes de la barre de menus du Mac
│   ├── useFolderDrop.ts    Dossiers déposés sur la fenêtre
│   ├── useThumbnailPreparation.ts  Vignettes et analyse des photos faites à l'avance (Mac : macOS sur secteur ; web : vignettes, page calme)
│   ├── useTileDrag.ts      Glisser des vignettes vers la barre latérale (au pointeur)
│   ├── useMarquee.ts       Sélection au rectangle, avec défilement près des bords
│   ├── useDisplayUrl.ts    Image affichable en taille réelle (conversion HEIC)
│   ├── useInView.ts        Observateur de visibilité partagé par les vignettes
│   └── useTheme.ts
├── lib/
│   ├── mediaFile.ts        Accès commun aux fichiers (navigateur ou disque du Mac)
│   ├── metadataCache.ts    Métadonnées déjà lues, gardées d'une session à l'autre (IndexedDB)
│   ├── metadata.ts         Lecture EXIF (exifr) et vidéo (MediaInfo, WebAssembly), et éléments lus par macOS (testés)
│   ├── metadataParsers.ts  Dates, coordonnées, orientation (fonctions pures, testées)
│   ├── imageSize.ts        Dimensions lues dans l'en-tête (JPEG, PNG, GIF, WebP, HEIC)
│   ├── thumbnails.ts       Miniatures : cache limité, file par ordre d'urgence, annulation, préparation en arrière-plan (web)
│   ├── thumbnailWorkers.ts Fils qui fabriquent les vignettes hors de la page (web)
│   ├── thumbnailStore.ts   Vignettes gardées dans le navigateur entre deux visites (web)
│   ├── thumbnailPlan.ts    Tailles des vignettes et ordre de préparation (testés)
│   ├── batchReader.ts      Demandes regroupées en lots vers l'application (testé)
│   ├── taskQueue.ts        File de tâches à priorité, avec annulation (testée)
│   ├── galleryLayout.ts    Rangées de la galerie calculées d'avance (testées)
│   ├── fullscreen.ts       Plein écran : fenêtre de l'application ou page du navigateur
│   ├── library.ts          Filtres, recherche, tri, regroupement, plan d'import (testés)
│   ├── searchQuery.ts      Recherche découpée en demandes : contenu, texte, informations du fichier (testée)
│   ├── contentDictionary.ts, words.ts  Contenus en français, mots sans accents ni pluriel (testés)
│   ├── collections.ts      Collections de la page Explorer (testées)
│   ├── filters.ts          Filtres rapides et leurs nombres (testés)
│   ├── exportCsv.ts        Export des informations en CSV (testé)
│   ├── manualPlaces.ts     Lieux ajoutés à la main, suggestions, recherche de ville (testés)
│   ├── activity.ts         Travaux en cours : nombres, vitesse, temps restant, courbes (testés)
│   ├── importQueue.ts      File d'attente des dossiers : un par disque, ordre modifiable (testée)
│   ├── folderRules.ts      Dossiers prioritaires, exclus ou non analysés (testés)
│   ├── cleanup.ts          Sortes de fichiers à trier, seuils du flou (testés)
│   ├── duplicates.ts       Doublons : candidats de même taille, groupes, copie à garder (testés)
│   ├── duplicateMerge.ts   Ce que la copie gardée reprend des autres, et ce qui se contredit (testé)
│   ├── duplicateSearch.ts  Recherche des doublons par petits lots
│   ├── printCache.ts       Empreintes gardées d'une session à l'autre (IndexedDB)
│   ├── clocks.ts           Dates plausibles : horloges jamais réglées écartées
│   ├── fileMarks.ts        Repères des fichiers mis à la corbeille : taille et prise de vue (testés)
│   ├── fingerprint.ts      Empreinte du contenu entier, dans le navigateur
│   ├── fileIdentity.ts     Empreinte rapide, pour reconnaître un fichier déplacé ou en double (testée)
│   ├── fileTracking.ts     Nouvelle place d'un fichier déplacé ou renommé (testée)
│   ├── copyGroups.ts       Fichiers à copier ensemble (testés)
│   ├── exifBlock.ts        Métadonnées reprises dans une copie retouchée : EXIF, XMP, IPTC (testées)
│   ├── indexing.ts         Lecture des fichiers d'un dossier : par lots par macOS, sinon dans la page (testée)
│   ├── linkedFolders.ts    Dossiers suivis : noms uniques, renommage (testé)
│   ├── organize/           Rangement : fichiers liés et dates des noms (fileNames), dossiers réservés aux photos (reserved), plan (plan) (testés)
│   ├── readingPace.ts      Temps restant d'une lecture ou de l'analyse (testé)
│   ├── analysisStatus.ts   Avancement de l'analyse des photos, en mots (testé)
│   ├── unfinishedFolders.ts Lectures interrompues, à reprendre au lancement
│   ├── storage.ts          Données enregistrées : navigateur, ou fichier de l'application Mac ; format des sauvegardes (testé)
│   ├── geocode.ts          Noms de lieux (Nominatim) avec cache et file d'attente
│   ├── places.ts           Ville la plus proche hors ligne, lieux par pays et ville (testé)
│   ├── perf.ts             Mesures de durée (import, vignettes, affichage)
│   └── …
└── components/
    ├── Gallery.tsx, PlacesView.tsx, FoldersView.tsx, SettingsView.tsx
    ├── PlacesList.tsx      Liste des lieux par pays et par ville
    ├── ExploreView.tsx     Page Explorer : collections automatiques
    ├── GalleryTimeline.tsx Frise chronologique pour sauter d'un mois à l'autre
    ├── FilterChips.tsx     Filtres rapides au-dessus de la galerie
    ├── ItemContextMenu.tsx Menu du clic droit
    ├── GalleryPage.tsx     Page de galerie : filtres, actions de la vue, galerie
    ├── PlaceDialog.tsx     Choisir le lieu d'une photo
    ├── DuplicatesView.tsx  Page des doublons
    ├── cleanup/            Onglet Ménage, fichiers illisibles, règles des dossiers
    ├── activity/           Panneau Activité et courbes
    ├── organize/           Aperçu d'un rangement, avancée et rangements faits
    ├── CommandPalette.tsx  Palette de commandes (⌘K)
    ├── ShortcutsHelp.tsx   Aide des raccourcis (?)
    ├── StatusBar.tsx       Barre d'état
    ├── settings/           Éléments des réglages, ordre des onglets, analyse des photos, sauvegardes
    ├── viewer/             Visionneuse, bande de vignettes, diaporama, zoom, panneau d'infos, retouche
    └── ui/                 Boutons, fenêtres de dialogue, menus, notifications

src-tauri/                  Application Mac (Rust)
├── src/files.rs            Lecture des dossiers, présence du disque, lecture partielle, Corbeille, écriture sans écrasement, enregistrement d'un export, empreintes SHA-256 (testé)
├── src/copy.rs             Copie vérifiée : place, relecture, dates, étiquettes, sans écrasement (testé)
├── src/duplicates.rs       Copies exactes : dernière comparaison, dates et étiquettes reportées sur celle qu'on garde (testé)
├── src/organize.rs         Rangement en vrais dossiers : déplacements sans écrasement, journal, retour en arrière (testé)
├── src/watch.rs            Suivi des dossiers en direct (FSEvents de macOS) (testé)
├── src/thumbnails.rs       Vignettes (ImageIO, AVFoundation) servies à l'adresse thumb://, gardées sur le disque, préparées à l'avance sur secteur (testé)
├── src/analysis.rs         Analyse des photos en arrière-plan : quoi analyser, pause, échecs (testé)
├── src/analysis_store.rs   Résultats de l'analyse (SQLite de macOS) : reprise, photos déplacées ou effacées (testé)
├── src/analysis_search.rs  Recherche dans ces résultats, en mémoire (testée)
├── src/vision.rs           Ce que macOS voit dans une image (Vision), et sa netteté (testé)
├── src/media_info.rs       Informations des photos (ImageIO) et des vidéos (boîtes MP4 / QuickTime), plusieurs cœurs (testé)
├── src/library.rs          Fichier de la bibliothèque : écriture sûre, copie quotidienne, reprise, export et import (testé)
├── src/menu.rs             Barre de menus en français
├── src/bench.rs            Journal de mesures (actif seulement avec METAMAP_BENCH)
├── tauri.conf.json         Fenêtre, règles de sécurité (CSP), paquet macOS
└── app-icon.svg            Dessin de l'icône (icônes générées avec `npx tauri icon`)
```

Les bibliothèques lourdes (conversion HEIC, analyse vidéo, carte, retouche) et la liste des villes sont chargées seulement quand on en a besoin.

### Noms de villes et fuseaux horaires

`src/data/villes.tsv` (nom, pays, position, population de 31 700 villes) est tiré du fichier [cities15000](https://download.geonames.org/export/dump/) de [GeoNames](https://www.geonames.org/), sous licence [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Les quartiers et arrondissements en sont écartés. Pour le mettre à jour :

```bash
curl -fLO https://download.geonames.org/export/dump/cities15000.zip && unzip cities15000.zip
python3 -I scripts/places/build_cities.py cities15000.txt src/data/villes.tsv
python3 -I scripts/places/build_zones.py
```

## Contribuer

Les [signalements de problèmes](https://github.com/Polo1002/metamap/issues/new?template=probleme.yml), les [idées](https://github.com/Polo1002/metamap/discussions/categories/id%C3%A9es) et les propositions de changements sont bienvenus, en français ou en anglais. Avant d'envoyer une modification, `npm run check` (types, lint, tests) et `npm run build && npm run e2e` doivent passer ; pour l'application Mac, `cargo fmt`, `cargo clippy --all-targets -- -D warnings` et `cargo test --lib` dans `src-tauri/`.

## Licence

MetaMap est distribuée sous [licence MIT](LICENSE) : vous pouvez l'utiliser, la modifier et la partager librement, en gardant la mention de licence.

- La liste des villes vient de [GeoNames](https://www.geonames.org/) (licence [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
- Les fonds de carte et les noms de lieux précis viennent d'[OpenStreetMap](https://www.openstreetmap.org/copyright) (© les contributeurs d'OpenStreetMap, licence ODbL) ; la carte affiche cette mention.

## Historique

La première version a été générée avec Gemini dans Google AI Studio. La version 2 est une refonte complète : architecture modulaire, TypeScript strict, tests, correction des plantages (galerie au premier import, imports bloqués par une vidéo illisible, HEIC ignorés, thème automatique, corbeille qui ne se rafraîchissait pas) et nouvelle interface. Elle existe aussi en application Mac.
