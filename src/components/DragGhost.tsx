import { useThumbnailUrl } from '../hooks/useThumbnailUrl';
import type { TileDrag } from '../hooks/useTileDrag';
import type { Album } from '../types';

function dropLabel(over: string | null, albums: Album[]): string | null {
  if (!over) return null;
  if (over === 'favorites') return 'Ajouter aux favoris';
  if (over === 'trash') return 'Mettre à la corbeille';
  if (over === 'new-album') return 'Créer un album';
  const album = albums.find((entry) => `album:${entry.id}` === over);
  return album ? `Ajouter à « ${album.name} »` : null;
}

/** Ce qui suit le pointeur pendant un glisser de vignettes : la photo, le nombre d'éléments et la cible. */
export function DragGhost({ drag, albums }: { drag: TileDrag; albums: Album[] }) {
  const url = useThumbnailUrl(drag.item, 0);
  const label = dropLabel(drag.over, albums);
  const several = drag.ids.length > 1;
  return (
    <div className="pointer-events-none fixed z-[95] flex items-center gap-2" style={{ left: drag.x + 14, top: drag.y + 10 }} aria-hidden>
      <div className="relative size-14">
        {several && <div className="absolute inset-0 translate-x-1.5 -translate-y-1.5 rotate-6 rounded-lg border-2 border-white bg-tile shadow-md" />}
        <div className="absolute inset-0 overflow-hidden rounded-lg border-2 border-white bg-tile shadow-lg">
          {url && <img src={url} alt="" className="size-full object-cover" />}
        </div>
        {several && (
          <span className="absolute -top-2 -right-2 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-xs font-semibold text-on-accent tabular-nums">
            {drag.ids.length.toLocaleString('fr-FR')}
          </span>
        )}
      </div>
      {label && <span className="rounded-md bg-ink px-2 py-1 text-[13px] font-medium whitespace-nowrap text-paper shadow-lg">{label}</span>}
    </div>
  );
}
