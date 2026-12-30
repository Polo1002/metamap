import type { ReactNode } from 'react';

/** Ligne du panneau d'informations : une icône, puis ce qu'elle annonce. */
export function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex gap-3.5">
      <div className="mt-0.5 shrink-0 text-faint [&_svg]:size-[18px]">{icon}</div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
