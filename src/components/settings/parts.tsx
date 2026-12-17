import type { ReactNode } from 'react';

/** Rubrique des réglages : titre et explication à gauche, réglages à droite. */
export function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="grid gap-4 border-t border-line py-8 first:border-t-0 first:pt-2 md:grid-cols-[220px_minmax(0,1fr)] md:gap-10">
      <div>
        <h2 className="font-display text-lg font-semibold tracking-tight">{title}</h2>
        {description && <p className="mt-1 text-sm leading-relaxed text-muted">{description}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-1">{children}</div>
    </section>
  );
}

export function SettingRow({ label, hint, control }: { label: string; hint?: ReactNode; control: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 py-2.5">
      <div className="min-w-0">
        <p className="text-ink">{label}</p>
        {hint && <div className="text-sm leading-snug text-muted">{hint}</div>}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

export const selectClass = 'h-9 rounded-lg border border-line bg-surface px-3 text-[15px] text-ink focus:border-accent focus:outline-none';
