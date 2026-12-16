import { cn } from '../lib/utils';

export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cn('size-7 shrink-0', className)}>
      <rect width="32" height="32" rx="7" className="fill-ink" />
      <path d="M6 21c3-1 5-4 9-4s6 3 11 2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" className="text-faint" />
      <path d="M6 25.5c3.5-1 6-3 10-3s6.5 2 10 1.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" className="text-faint" />
      <path d="M16 5.5a5.5 5.5 0 0 0-5.5 5.5c0 4.2 5.5 9.5 5.5 9.5s5.5-5.3 5.5-9.5A5.5 5.5 0 0 0 16 5.5z" className="fill-pin" />
      <circle cx="16" cy="11" r="2.1" className="fill-paper" />
    </svg>
  );
}

/** Pseudo-aléatoire déterministe : le dessin est identique à chaque affichage. */
function seeded(seed: number) {
  let value = seed;
  return () => {
    value = (value * 16807) % 2147483647;
    return (value - 1) / 2147483646;
  };
}

function contourPath(cx: number, cy: number, radius: number, wobble: number[], phase: number): string {
  const steps = 72;
  const points: Array<[number, number]> = [];
  for (let i = 0; i < steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    let r = radius;
    wobble.forEach((amplitude, index) => {
      r += amplitude * radius * Math.sin(angle * (index + 2) + phase * (index + 1));
    });
    points.push([cx + Math.cos(angle) * r * 1.35, cy + Math.sin(angle) * r]);
  }
  // Courbe lissée passant par les points (Catmull-Rom → Bézier).
  let d = `M${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}`;
  for (let i = 0; i < steps; i++) {
    const p0 = points[(i - 1 + steps) % steps];
    const p1 = points[i];
    const p2 = points[(i + 1) % steps];
    const p3 = points[(i + 2) % steps];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return `${d} Z`;
}

const random = seeded(42);
const HILLS = [
  { cx: 660, cy: 200, levels: 11, spacing: 17, wobble: [0.09, 0.05, 0.03] },
  { cx: 860, cy: 470, levels: 8, spacing: 19, wobble: [0.07, 0.06, 0.02] },
  { cx: 120, cy: 520, levels: 6, spacing: 18, wobble: [0.08, 0.04, 0.03] },
].map((hill) => ({
  ...hill,
  paths: Array.from({ length: hill.levels }, (_, level) =>
    contourPath(hill.cx, hill.cy, 18 + level * hill.spacing, hill.wobble, random() * 0.6 + level * 0.08),
  ),
}));

/** Courbes de niveau : la signature visuelle de MetaMap (photos + cartographie). */
export function ContourArt({ className, withPin }: { className?: string; withPin?: boolean }) {
  return (
    <svg viewBox="0 0 900 520" preserveAspectRatio="xMidYMid slice" aria-hidden className={className}>
      {HILLS.map((hill) =>
        hill.paths.map((d, level) => (
          <path
            key={`${hill.cx}-${level}`}
            d={d}
            fill="none"
            stroke="currentColor"
            strokeWidth={level % 5 === 4 ? 1.6 : 0.9}
            opacity={level % 5 === 4 ? 0.55 : 0.32}
          />
        )),
      )}
      {withPin && (
        <g transform="translate(648 158)">
          <path d="M12 0C5.4 0 0 5.3 0 11.9 0 20.8 12 32 12 32s12-11.2 12-20.1C24 5.3 18.6 0 12 0z" className="fill-pin" />
          <circle cx="12" cy="12" r="4.4" className="fill-paper" />
        </g>
      )}
    </svg>
  );
}
