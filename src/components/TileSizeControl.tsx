import { Image } from 'lucide-react';
import { TILE_SIZES } from '../lib/settings';

const MAX = TILE_SIZES.length - 1;

/** Taille des vignettes : curseur à cinq crans, comme le zoom d'une photothèque. Aussi ⌘+ / ⌘− et le pincement. */
export function TileSizeControl({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <div className="hidden items-center gap-1 sm:flex" title="Taille des vignettes (⌘+ et ⌘−, ou pincement du pavé tactile)">
      <button
        type="button"
        aria-label="Vignettes plus petites"
        disabled={value <= 0}
        onClick={() => onChange(value - 1)}
        className="flex size-7 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-ink disabled:opacity-40"
      >
        <Image className="size-3.5" />
      </button>
      <input
        type="range"
        min={0}
        max={MAX}
        step={1}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        aria-label="Taille des vignettes"
        aria-valuetext={['Très petites', 'Petites', 'Moyennes', 'Grandes', 'Très grandes'][value]}
        className="h-1 w-24 cursor-pointer accent-accent"
      />
      <button
        type="button"
        aria-label="Vignettes plus grandes"
        disabled={value >= MAX}
        onClick={() => onChange(value + 1)}
        className="flex size-7 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-ink disabled:opacity-40"
      >
        <Image className="size-[18px]" />
      </button>
    </div>
  );
}
