import { useState, type PointerEvent } from 'react';
import type { Point } from '../../lib/activity';

interface CurveProps {
  points: readonly Point[];
  /** Haut de l'échelle ; sinon, un nombre rond au-dessus du plus grand. */
  max?: number;
  format: (value: number) => string;
  /** Ce que montre la courbe, pour les lecteurs d'écran. */
  label: string;
}

const HEIGHT = 96;
const clock = (at: number) => new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Nombre rond juste au-dessus : 1, 2, 5, 10, 20, 50… */
export function niceCeiling(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((step) => step * power).find((step) => step >= value * 0.999)!;
}

/** Courbe d'une seule grandeur dans le temps ; au survol, la valeur et l'heure du point le plus proche. */
export function Curve({ points, max, format, label }: CurveProps) {
  const [hovered, setHovered] = useState<number | null>(null);
  if (points.length < 2) return <p className="flex h-24 items-center justify-center text-sm text-muted">La courbe se dessine après quelques secondes.</p>;

  const top = max ?? niceCeiling(Math.max(...points.map(({ value }) => value)));
  const [start, end] = [points[0].at, points.at(-1)!.at];
  const x = (at: number) => ((at - start) / Math.max(1, end - start)) * 100;
  const y = (value: number) => HEIGHT - (Math.min(value, top) / top) * HEIGHT;
  const line = points.map(({ at, value }, index) => `${index === 0 ? 'M' : 'L'}${x(at).toFixed(2)} ${y(value).toFixed(2)}`).join('');
  const point = hovered === null ? null : (points[Math.min(hovered, points.length - 1)] ?? null);

  const hover = (event: PointerEvent<HTMLDivElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const at = start + ((event.clientX - left) / width) * (end - start);
    setHovered(points.reduce((best, entry, index) => (Math.abs(entry.at - at) < Math.abs(points[best].at - at) ? index : best), 0));
  };

  return (
    <figure className="m-0">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2">
        <div className="relative cursor-crosshair touch-none" onPointerMove={hover} onPointerLeave={() => setHovered(null)}>
          <svg viewBox={`0 0 100 ${HEIGHT}`} preserveAspectRatio="none" className="block h-24 w-full overflow-visible" role="img" aria-label={`${label} : ${format(points.at(-1)!.value)} à ${clock(end)}`}>
            {[0, HEIGHT / 2, HEIGHT].map((height) => (
              <line key={height} x1="0" x2="100" y1={height} y2={height} stroke="var(--color-line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            ))}
            <path d={`${line}L100 ${HEIGHT}L0 ${HEIGHT}Z`} fill="var(--color-accent)" opacity="0.1" />
            <path d={line} fill="none" stroke="var(--color-accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            {point && <line x1={x(point.at)} x2={x(point.at)} y1="0" y2={HEIGHT} stroke="var(--color-line-strong)" strokeWidth="1" vectorEffect="non-scaling-stroke" />}
          </svg>
          {point && (
            <>
              <span
                aria-hidden
                className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-accent"
                style={{ left: `${x(point.at)}%`, top: `${(y(point.value) / HEIGHT) * 100}%` }}
              />
              <span
                className="pointer-events-none absolute -top-1 z-10 -translate-y-full rounded-md border border-line bg-surface px-2 py-1 text-[13px] whitespace-nowrap text-ink shadow-lg"
                style={x(point.at) > 50 ? { right: `${100 - x(point.at)}%` } : { left: `${x(point.at)}%` }}
              >
                <span className="font-medium">{format(point.value)}</span> <span className="text-muted">à {clock(point.at)}</span>
              </span>
            </>
          )}
        </div>
        <div aria-hidden className="flex h-24 flex-col justify-between text-right text-xs leading-none text-faint tabular-nums">
          <span className="-translate-y-1/2">{format(top)}</span>
          <span>{format(top / 2)}</span>
          <span className="translate-y-1/2">0</span>
        </div>
      </div>
      <figcaption className="mt-1.5 flex justify-between text-xs text-faint tabular-nums">
        <span>{clock(start)}</span>
        <span>{clock(end)}</span>
      </figcaption>
    </figure>
  );
}
