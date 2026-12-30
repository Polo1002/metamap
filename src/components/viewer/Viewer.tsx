import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  FolderSearch,
  ImageOff,
  Info,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  Star,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { BadgeSettings, MapStyle, MediaItem } from '../../types';
import { useDisplayUrl } from '../../hooks/useDisplayUrl';
import { isFullscreen, onFullscreenChange, setFullscreen } from '../../lib/fullscreen';
import { downloadBlob, cn, isTyping } from '../../lib/utils';
import { isDesktopApp, revealInFinder, type WrittenFile } from '../../platform/desktop';
import { MediaBadges } from '../Gallery';
import { Button, IconButton } from '../ui/Button';
import { useToast } from '../ui/Toaster';
import { Filmstrip } from './Filmstrip';
import InfoPanel from './InfoPanel';
import { ZoomableImage, type ZoomHandle } from './ZoomableImage';

const EditModal = lazy(() => import('./EditModal'));

interface ViewerProps {
  items: MediaItem[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  favorites: ReadonlySet<string>;
  onToggleFavorite: (id: string) => void;
  inTrash: boolean;
  onTrash: (item: MediaItem) => void;
  onRestore: (item: MediaItem) => void;
  badges: BadgeSettings;
  mapStyle: MapStyle;
  placeNames: boolean;
  /** Application Mac : une copie retouchée vient d'être enregistrée à côté de l'original. */
  onCopySaved?: (written: WrittenFile, original: MediaItem) => void;
  /** Choisir ou corriger le lieu de l'élément affiché. */
  onEditPlace?: (item: MediaItem) => void;
  onSearch: (query: string) => void;
}

export default function Viewer(props: ViewerProps) {
  const { items, index, onIndexChange, onClose } = props;
  const item = items[index] ?? null;
  const display = useDisplayUrl(item);
  const notify = useToast();
  const zoomRef = useRef<ZoomHandle>(null);
  const [showInfo, setShowInfo] = useState(() => window.innerWidth >= 1280);
  const [editing, setEditing] = useState(false);
  const [scale, setScale] = useState(1);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const [fullscreen, setFullscreenState] = useState(false);
  /** Plein écran demandé par la visionneuse (et non déjà là) : on en sort en la quittant. */
  const ownFullscreen = useRef(false);
  const [slideshow, setSlideshow] = useState<{ paused: boolean } | null>(null);
  /** Diaporama : commandes affichées après un mouvement de souris, cachées ensuite. */
  const [controlsVisible, setControlsVisible] = useState(true);

  const hasPrev = index > 0;
  const hasNext = index < items.length - 1;
  const goPrev = useCallback(() => hasPrev && onIndexChange(index - 1), [hasPrev, index, onIndexChange]);
  const goNext = useCallback(() => hasNext && onIndexChange(index + 1), [hasNext, index, onIndexChange]);

  const favorite = item ? props.favorites.has(item.id) : false;
  const browserFile = item?.file.browserFile ?? null;
  const canShare = Boolean(browserFile && typeof navigator.canShare === 'function' && navigator.canShare({ files: [browserFile] }));

  const trashOrRestore = useCallback(() => {
    if (!item) return;
    if (props.inTrash) props.onRestore(item);
    else props.onTrash(item);
  }, [item, props]);

  // Plein écran : état suivi, même quand on en sort par le menu ou par Échap.
  useEffect(() => {
    let active = true;
    void isFullscreen().then((on) => active && setFullscreenState(on));
    const stop = onFullscreenChange((on) => {
      setFullscreenState(on);
      if (!on) ownFullscreen.current = false;
    });
    return () => {
      active = false;
      stop();
      if (ownFullscreen.current) void setFullscreen(false);
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    const next = !fullscreen;
    ownFullscreen.current = next;
    setFullscreen(next).catch(() => notify({ tone: 'error', title: 'Le plein écran n’est pas disponible' }));
  }, [fullscreen, notify]);

  const startSlideshow = useCallback(() => {
    setSlideshow({ paused: false });
    setControlsVisible(true);
    if (!fullscreen) {
      ownFullscreen.current = true;
      void setFullscreen(true).catch(() => undefined);
    }
  }, [fullscreen]);

  const stopSlideshow = useCallback(() => {
    setSlideshow(null);
    if (ownFullscreen.current) {
      ownFullscreen.current = false;
      void setFullscreen(false).catch(() => undefined);
    }
  }, []);

  /** Diaporama : élément suivant, ou fin du diaporama après le dernier. */
  const advance = useCallback(() => {
    if (hasNext) onIndexChange(index + 1);
    else stopSlideshow();
  }, [hasNext, index, onIndexChange, stopSlideshow]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    if (editing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      // Une fenêtre ouverte par-dessus (lieu, confirmation) garde le clavier pour elle.
      if (document.querySelector('[role="dialog"]:not([data-viewer])')) return;
      switch (event.key) {
        case 'Escape':
          if (slideshow) stopSlideshow();
          else if (fullscreen && ownFullscreen.current) toggleFullscreen();
          else onClose();
          break;
        case ' ':
          if (!slideshow) return;
          setSlideshow((current) => (current ? { paused: !current.paused } : current));
          setControlsVisible(true);
          break;
        case 'ArrowLeft':
          goPrev();
          break;
        case 'ArrowRight':
          goNext();
          break;
        case 'i':
        case 'I':
          setShowInfo((value) => !value);
          break;
        case 'f':
        case 'F':
          if (item) props.onToggleFavorite(item.id);
          break;
        case 'Delete':
        case 'Backspace':
          trashOrRestore();
          break;
        case '+':
        case '=':
          zoomRef.current?.zoomIn();
          break;
        case '-':
          zoomRef.current?.zoomOut();
          break;
        case '0':
          zoomRef.current?.reset();
          break;
        default:
          return;
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editing, goNext, goPrev, item, onClose, props, trashOrRestore, slideshow, stopSlideshow, fullscreen, toggleFullscreen]);

  const status = display.status === 'ready' && display.url === brokenUrl ? 'error' : display.status;
  const imageReady = item?.kind === 'image' && status === 'ready';

  // Diaporama : une photo reste 4 secondes ; une vidéo passe à la suite quand elle est finie.
  useEffect(() => {
    if (!slideshow || slideshow.paused || !imageReady) return;
    const timer = setTimeout(advance, 4000);
    return () => clearTimeout(timer);
  }, [slideshow, imageReady, advance]);

  // Diaporama : un fichier illisible ne bloque pas la suite.
  useEffect(() => {
    if (!slideshow || slideshow.paused || status !== 'error') return;
    const timer = setTimeout(advance, 1500);
    return () => clearTimeout(timer);
  }, [slideshow, status, advance]);

  // Diaporama : la photo suivante est chargée à l'avance (application Mac : lecture directe du fichier).
  const nextUrl = slideshow && hasNext && items[index + 1].kind === 'image' ? items[index + 1].file.directUrl : null;
  useEffect(() => {
    if (!nextUrl) return;
    const image = new Image();
    image.src = nextUrl;
  }, [nextUrl]);

  // Diaporama : commandes et pointeur cachés après 2,5 secondes sans mouvement.
  useEffect(() => {
    if (!slideshow || slideshow.paused || !controlsVisible) return;
    const timer = setTimeout(() => setControlsVisible(false), 2500);
    return () => clearTimeout(timer);
  }, [slideshow, controlsVisible]);

  if (!item) return null;

  const share = async () => {
    if (!browserFile) return;
    try {
      await navigator.share({ files: [browserFile], title: item.name });
    } catch (error) {
      if ((error as Error).name !== 'AbortError') notify({ tone: 'error', title: 'Le partage a échoué' });
    }
  };

  const reveal = () => {
    if (item.file.path) revealInFinder(item.file.path).catch(() => notify({ tone: 'error', title: 'Le fichier est introuvable dans le Finder' }));
  };

  return (
    <div
      className={cn('fixed inset-0 z-[100] flex animate-fade-in bg-[#0d100f] text-white', slideshow && !controlsVisible && 'cursor-none')}
      role="dialog"
      aria-modal="true"
      aria-label={`Aperçu de ${item.name}`}
      data-viewer
      onPointerMove={slideshow ? () => setControlsVisible(true) : undefined}
    >
      <div className="relative min-w-0 flex-1">
        {/* Média */}
        <div className={cn('absolute inset-0', slideshow ? 'p-0' : cn('pt-16 pb-4', items.length > 1 && '[@media(min-height:560px)]:pb-[84px]'))}>
          <div key={slideshow ? item.id : undefined} className={cn('relative size-full', slideshow && 'animate-[fade-in_700ms_ease-out]')}>
            {status === 'loading' && (
              <div className="absolute inset-0 flex items-center justify-center text-white/60">
                <Loader2 className="size-7 animate-spin" aria-label="Chargement" />
              </div>
            )}
            {status === 'error' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-white/75">
                <ImageOff className="size-9" strokeWidth={1.5} />
                {isDesktopApp ? (
                  <>
                    <p className="text-lg font-medium text-white">Ce fichier ne peut pas être affiché dans MetaMap.</p>
                    <p className="max-w-md text-white/60">Affichez-le dans le Finder pour l’ouvrir avec une autre application.</p>
                  </>
                ) : (
                  <>
                    <p className="text-lg font-medium text-white">Ce fichier ne peut pas être affiché dans le navigateur.</p>
                    <p className="max-w-md text-white/60">Téléchargez-le pour l’ouvrir avec une autre application.</p>
                  </>
                )}
              </div>
            )}
            {display.status === 'ready' &&
              status === 'ready' &&
              (item.kind === 'video' ? (
                <video
                  key={display.url}
                  src={display.url}
                  controls
                  autoPlay
                  playsInline
                  onEnded={slideshow && !slideshow.paused ? advance : undefined}
                  onError={() => setBrokenUrl(display.url)}
                  className="absolute inset-0 size-full object-contain outline-none"
                />
              ) : (
                <ZoomableImage key={display.url} ref={zoomRef} src={display.url} alt={item.name} onScaleChange={setScale} onError={() => setBrokenUrl(display.url)} />
              ))}
          </div>
        </div>

        {/* Barre d'outils */}
        <div
          data-tauri-drag-region
          className={cn(
            'absolute inset-x-0 top-0 flex h-16 items-center gap-2 bg-gradient-to-b from-black/70 to-transparent px-3',
            !fullscreen && 'desktop:pl-[84px]',
            slideshow && 'hidden',
          )}
        >
          <IconButton tone="onDark" label="Fermer (Échap)" onClick={onClose}>
            <ArrowLeft />
          </IconButton>
          <div className="min-w-0 flex-1 pl-1">
            <p className="truncate text-[15px] font-medium">{item.name}</p>
            <p className="text-[13px] text-white/60 tabular-nums">
              {index + 1} sur {items.length}
            </p>
          </div>

          <div className="mr-1 hidden flex-wrap gap-1 md:flex">
            <MediaBadges item={item} badges={props.badges} />
          </div>

          {item.kind === 'image' && status === 'ready' && (
            <>
              <IconButton tone="onDark" label={scale > 1.01 ? 'Revenir à la vue entière (0)' : 'Zoomer (+)'} onClick={() => (scale > 1.01 ? zoomRef.current?.reset() : zoomRef.current?.zoomIn())}>
                {scale > 1.01 ? <ZoomOut /> : <ZoomIn />}
              </IconButton>
              <IconButton tone="onDark" label="Retoucher une copie" onClick={() => setEditing(true)}>
                <SlidersHorizontal />
              </IconButton>
            </>
          )}
          {items.length > 1 && (
            <IconButton tone="onDark" label="Diaporama" onClick={startSlideshow}>
              <Play />
            </IconButton>
          )}
          <IconButton tone="onDark" label={fullscreen ? 'Quitter le plein écran' : 'Plein écran'} onClick={toggleFullscreen}>
            {fullscreen ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
          {isDesktopApp ? (
            <IconButton tone="onDark" label="Afficher dans le Finder" onClick={reveal}>
              <FolderSearch />
            </IconButton>
          ) : (
            <IconButton tone="onDark" label="Télécharger l’original" onClick={() => void item.file.blob().then((blob) => downloadBlob(blob, item.name))}>
              <Download />
            </IconButton>
          )}
          {canShare && (
            <IconButton tone="onDark" label="Partager" onClick={share}>
              <Share2 />
            </IconButton>
          )}
          <IconButton tone="onDark" label={favorite ? 'Retirer des favoris (F)' : 'Ajouter aux favoris (F)'} active={favorite} onClick={() => props.onToggleFavorite(item.id)}>
            <Star className={cn(favorite && 'fill-current text-[#ffd25e]')} />
          </IconButton>
          <IconButton tone="onDark" label="Informations (I)" active={showInfo} onClick={() => setShowInfo((value) => !value)}>
            <Info />
          </IconButton>
          {props.inTrash ? (
            <Button size="sm" className="ml-1 border-white/20 bg-white/10 text-white hover:bg-white/20" icon={<RotateCcw className="size-4" />} onClick={trashOrRestore}>
              Restaurer
            </Button>
          ) : (
            <IconButton tone="onDark" label="Mettre à la corbeille (Suppr)" onClick={trashOrRestore}>
              <Trash2 />
            </IconButton>
          )}
        </div>

        {hasPrev && !slideshow && (
          <button
            type="button"
            aria-label="Précédent (←)"
            onClick={goPrev}
            className="absolute top-1/2 left-3 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/35 text-white/90 backdrop-blur-sm transition hover:bg-black/60"
          >
            <ChevronLeft className="size-6" />
          </button>
        )}
        {hasNext && !slideshow && (
          <button
            type="button"
            aria-label="Suivant (→)"
            onClick={goNext}
            className="absolute top-1/2 right-3 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/35 text-white/90 backdrop-blur-sm transition hover:bg-black/60"
          >
            <ChevronRight className="size-6" />
          </button>
        )}

        {items.length > 1 && !slideshow && (
          <div className="absolute inset-x-0 bottom-0 hidden h-[84px] bg-gradient-to-t from-black/60 to-transparent px-3 [@media(min-height:560px)]:block">
            <Filmstrip items={items} index={index} onSelect={onIndexChange} />
          </div>
        )}

        {slideshow && (
          <div
            className={cn(
              'absolute bottom-8 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/60 p-1.5 pl-4 backdrop-blur-md transition-opacity duration-300',
              controlsVisible || slideshow.paused ? 'opacity-100' : 'pointer-events-none opacity-0',
            )}
          >
            <span className="mr-2 text-sm text-white/75 tabular-nums">
              {index + 1} sur {items.length}
            </span>
            <IconButton
              tone="onDark"
              label={slideshow.paused ? 'Reprendre (Espace)' : 'Pause (Espace)'}
              onClick={() => setSlideshow((current) => (current ? { paused: !current.paused } : current))}
            >
              {slideshow.paused ? <Play /> : <Pause />}
            </IconButton>
            <IconButton tone="onDark" label="Quitter le diaporama (Échap)" onClick={stopSlideshow}>
              <X />
            </IconButton>
          </div>
        )}
      </div>

      {showInfo && !slideshow && (
        <div className="absolute inset-y-0 right-0 z-10 animate-slide-in-right shadow-2xl xl:relative xl:animate-none xl:shadow-none">
          <InfoPanel item={item} mapStyle={props.mapStyle} placeNames={props.placeNames} onClose={() => setShowInfo(false)} onEditPlace={props.inTrash ? undefined : props.onEditPlace} onSearch={props.onSearch} />
        </div>
      )}

      {editing && display.status === 'ready' && (
        <Suspense fallback={null}>
          <EditModal item={item} imageUrl={display.url} onClose={() => setEditing(false)} onCopySaved={props.onCopySaved} />
        </Suspense>
      )}
    </div>
  );
}
