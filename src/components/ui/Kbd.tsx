import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';

/** Touche de clavier dessinée (raccourcis). */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded border border-line-strong bg-surface px-1 font-sans text-[11px] leading-none font-medium text-muted shadow-[0_1px_0_var(--color-line-strong)]',
        className,
      )}
    >
      {children}
    </kbd>
  );
}
