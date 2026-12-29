import type { ReactNode } from 'react';

/** Rubrique des réglages : titre et explication à gauche, réglages à droite dans un cadre. */
export function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="grid gap-3 py-5 first:pt-2 md:grid-cols-[220px_minmax(0,1fr)] md:gap-10">
      <div className="md:pt-3">
        <h2 className="font-display text-lg font-semibold tracking-tight">{title}</h2>
        {description && <p className="mt-1 text-sm leading-relaxed text-muted">{description}</p>}
      </div>
      <div className="min-w-0 divide-y divide-line rounded-xl border border-line bg-surface px-4">{children}</div>
    </section>
  );
}

interface SettingRowProps {
  label: string;
  hint?: ReactNode;
  /** Pictogramme dont parle le réglage, montré après son nom. */
  example?: ReactNode;
  control: ReactNode;
}

export function SettingRow({ label, hint, example, control }: SettingRowProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-48">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ink">
          {label}
          {example}
        </div>
        {hint && <div className="mt-0.5 text-sm leading-snug text-muted">{hint}</div>}
      </div>
      {control && <div className="shrink-0">{control}</div>}
    </div>
  );
}
