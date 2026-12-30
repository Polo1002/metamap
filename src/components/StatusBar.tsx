import type { ReactNode } from 'react';
import { Kbd } from './ui/Kbd';

const MOD = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

/** Barre d'état en bas de la galerie : ce qui est affiché ou sélectionné, et l'accès aux commandes. */
export function StatusBar({ children, onOpenPalette, onOpenShortcuts }: { children: ReactNode; onOpenPalette: () => void; onOpenShortcuts: () => void }) {
  return (
    <footer className="sticky bottom-0 z-20 flex h-[33px] select-none shrink-0 items-center gap-4 border-t border-line bg-paper/92 px-4 text-[13px] text-muted backdrop-blur-md sm:px-6">
      <p className="min-w-0 truncate tabular-nums" aria-live="polite">
        {children}
      </p>
      <div className="ml-auto hidden shrink-0 items-center gap-1 md:flex">
        <button type="button" onClick={onOpenPalette} className="inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 hover:bg-surface-2 hover:text-ink">
          <Kbd>{MOD}</Kbd>
          <Kbd>K</Kbd>
          Commandes
        </button>
        <button type="button" onClick={onOpenShortcuts} className="inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 hover:bg-surface-2 hover:text-ink">
          <Kbd>?</Kbd>
          Raccourcis
        </button>
      </div>
    </footer>
  );
}

export { MOD };
