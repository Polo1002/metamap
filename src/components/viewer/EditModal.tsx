import { Download, Loader2, RotateCcw, RotateCw, Save, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import Cropper, { type Area } from 'react-easy-crop';
import type { MediaItem } from '../../types';
import { copyMetadata, DEFAULT_ADJUSTMENTS, filterCss, renderEditedImage, type Adjustments } from '../../lib/imageEditor';
import { cn, downloadBlob } from '../../lib/utils';
import { isDesktopApp, revealInFinder, saveNextTo, type WrittenFile } from '../../platform/desktop';
import { Button, IconButton } from '../ui/Button';
import { useToast } from '../ui/Toaster';

interface EditModalProps {
  item: MediaItem;
  imageUrl: string;
  onClose: () => void;
  /** Application Mac : copie enregistrée à côté de l'original. */
  onCopySaved?: (written: WrittenFile, original: MediaItem) => void;
}

type AspectChoice = 'original' | 'square' | '4:3' | '3:2' | '16:9' | 'portrait';

const ASPECT_LABELS: Record<AspectChoice, string> = {
  original: 'Original',
  square: 'Carré',
  '4:3': '4:3',
  '3:2': '3:2',
  '16:9': '16:9',
  portrait: '4:5',
};

function aspectValue(choice: AspectChoice, item: MediaItem, rotation: number): number {
  const quarter = Math.abs(rotation / 90) % 2 === 1;
  const original = item.width > 0 && item.height > 0 ? item.width / item.height : 4 / 3;
  switch (choice) {
    case 'square':
      return 1;
    case '4:3':
      return 4 / 3;
    case '3:2':
      return 3 / 2;
    case '16:9':
      return 16 / 9;
    case 'portrait':
      return 4 / 5;
    default:
      return quarter ? 1 / original : original;
  }
}

function Slider({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  return (
    <label className="flex flex-col gap-2">
      <span className="flex justify-between text-sm">
        <span className="text-white/80">{label}</span>
        <span className="text-white/55 tabular-nums">{value - 100 > 0 ? `+${value - 100}` : value - 100}</span>
      </span>
      <input type="range" className="range" min={min} max={max} value={value} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  );
}

function baseName(name: string) {
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(0, index) : name;
}

/** Retouche simple d'une copie : recadrage, rotation, lumière. L'original n'est jamais modifié. */
export default function EditModal({ item, imageUrl, onClose, onCopySaved }: EditModalProps) {
  const notify = useToast();
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [aspect, setAspect] = useState<AspectChoice>('original');
  const [adjustments, setAdjustments] = useState<Adjustments>(DEFAULT_ADJUSTMENTS);
  const [area, setArea] = useState<Area | null>(null);
  const [saving, setSaving] = useState(false);

  const update = (patch: Partial<Adjustments>) => setAdjustments((current) => ({ ...current, ...patch }));
  const rotate = (delta: number) => update({ rotation: (adjustments.rotation + delta + 360) % 360 });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, saving]);

  const save = async () => {
    if (!area) return;
    setSaving(true);
    try {
      const edited = await renderEditedImage(imageUrl, area, adjustments);
      const complete = await copyMetadata(item, edited, { width: Math.round(area.width), height: Math.round(area.height) });
      const filename = `${baseName(item.name)}-retouche.jpg`;
      if (isDesktopApp && item.file.path) {
        const written = await saveNextTo(item.file.path, filename, complete);
        onCopySaved?.(written, item);
        notify({
          tone: 'success',
          title: 'Copie retouchée enregistrée',
          description: `« ${written.path.split('/').pop()} » est à côté de l’original, qui n’a pas été modifié.`,
          action: { label: 'Afficher dans le Finder', onClick: () => void revealInFinder(written.path) },
        });
      } else {
        downloadBlob(complete, filename);
        notify({ tone: 'success', title: 'Copie retouchée enregistrée', description: `« ${filename} » est dans vos téléchargements. L’original n’a pas été modifié.` });
      }
      onClose();
    } catch (error) {
      console.error(error);
      notify({
        tone: 'error',
        title: 'La copie n’a pas pu être créée',
        description: isDesktopApp ? 'Vérifiez que le dossier de la photo accepte l’écriture.' : 'L’image est peut-être trop grande pour ce navigateur.',
      });
      setSaving(false);
    }
  };

  const modified = zoom !== 1 || aspect !== 'original' || JSON.stringify(adjustments) !== JSON.stringify(DEFAULT_ADJUSTMENTS);

  return (
    <div className="fixed inset-0 z-[150] flex animate-fade-in flex-col bg-[#0d100f] text-white" role="dialog" aria-modal="true" aria-label={`Retouche de ${item.name}`}>
      <div data-tauri-drag-region className="flex h-16 shrink-0 items-center gap-3 border-b border-white/10 px-3 desktop:pl-[84px]">
        <IconButton tone="onDark" label="Fermer sans enregistrer (Échap)" onClick={onClose} disabled={saving}>
          <X />
        </IconButton>
        <div className="min-w-0 flex-1">
          <p className="font-medium">Retoucher une copie</p>
          <p className="truncate text-[13px] text-white/55">{item.name}</p>
        </div>
        <Button
          variant="primary"
          onClick={save}
          disabled={!area || saving}
          icon={saving ? <Loader2 className="size-4 animate-spin" /> : isDesktopApp ? <Save className="size-4" /> : <Download className="size-4" />}
        >
          {saving ? 'Création de la copie…' : isDesktopApp ? 'Enregistrer la copie' : 'Télécharger la copie'}
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 max-md:flex-col">
        <div className="relative min-h-[50vh] flex-1">
          <Cropper
            image={imageUrl}
            crop={crop}
            zoom={zoom}
            rotation={adjustments.rotation}
            aspect={aspectValue(aspect, item, adjustments.rotation)}
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onCropComplete={(_, pixels) => setArea(pixels)}
            showGrid
            style={{ mediaStyle: { filter: filterCss(adjustments) } }}
          />
        </div>

        <div className="scrollbar-thin flex w-full shrink-0 flex-col gap-7 overflow-y-auto border-white/10 p-6 md:w-80 md:border-l">
          <section>
            <h3 className="mb-3 text-sm font-semibold text-white/90">Recadrage</h3>
            <div className="grid grid-cols-3 gap-1.5">
              {(Object.keys(ASPECT_LABELS) as AspectChoice[]).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  aria-pressed={aspect === choice}
                  onClick={() => setAspect(choice)}
                  className={cn(
                    'h-8 rounded-md text-sm transition-colors',
                    aspect === choice ? 'bg-white text-[#0d100f]' : 'bg-white/8 text-white/80 hover:bg-white/15',
                  )}
                >
                  {ASPECT_LABELS[choice]}
                </button>
              ))}
            </div>
            <label className="mt-5 flex flex-col gap-2">
              <span className="flex justify-between text-sm">
                <span className="text-white/80">Zoom</span>
                <span className="text-white/55 tabular-nums">{zoom.toFixed(1)}×</span>
              </span>
              <input type="range" className="range" min={1} max={4} step={0.05} value={zoom} onChange={(event) => setZoom(Number(event.target.value))} />
            </label>
          </section>

          <section>
            <h3 className="mb-3 text-sm font-semibold text-white/90">Rotation</h3>
            <div className="flex gap-2">
              <Button size="sm" className="flex-1 border-white/15 bg-white/8 text-white hover:bg-white/15" icon={<RotateCcw className="size-4" />} onClick={() => rotate(-90)}>
                Gauche
              </Button>
              <Button size="sm" className="flex-1 border-white/15 bg-white/8 text-white hover:bg-white/15" icon={<RotateCw className="size-4" />} onClick={() => rotate(90)}>
                Droite
              </Button>
            </div>
          </section>

          <section className="flex flex-col gap-5">
            <h3 className="-mb-2 text-sm font-semibold text-white/90">Lumière et couleur</h3>
            <Slider label="Luminosité" value={adjustments.brightness} min={40} max={160} onChange={(brightness) => update({ brightness })} />
            <Slider label="Contraste" value={adjustments.contrast} min={40} max={160} onChange={(contrast) => update({ contrast })} />
            <Slider label="Saturation" value={adjustments.saturation} min={0} max={200} onChange={(saturation) => update({ saturation })} />
          </section>

          <div className="mt-auto flex flex-col gap-3">
            <Button
              size="sm"
              className="border-white/15 bg-transparent text-white hover:bg-white/10"
              disabled={!modified}
              onClick={() => {
                setAdjustments(DEFAULT_ADJUSTMENTS);
                setZoom(1);
                setCrop({ x: 0, y: 0 });
                setAspect('original');
              }}
            >
              Tout réinitialiser
            </Button>
            <p className="text-[13px] leading-relaxed text-white/50">
              {isDesktopApp
                ? 'La copie est enregistrée en JPEG à côté de l’original, avec sa date, son appareil, son lieu, sa légende et ses mots-clés.'
                : 'La copie est enregistrée en JPEG dans vos téléchargements, avec la date, l’appareil, le lieu, la légende et les mots-clés de l’original.'}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
