import { FolderPlus, ShieldCheck, Upload } from 'lucide-react';
import type { ReactNode } from 'react';
import { ContourArt } from './Brand';
import { Button } from './ui/Button';
import { isDesktopApp } from '../platform/desktop';

export function Welcome({ onAddFolder }: { onAddFolder: () => void }) {
  return (
    <div className="relative flex min-h-[calc(100vh-4rem)] items-center overflow-hidden px-6 py-16 sm:px-12">
      <ContourArt withPin className="pointer-events-none absolute inset-0 size-full text-line-strong" />

      <div className="relative max-w-xl">
        <h1 className="font-display text-[44px] leading-[1.05] font-semibold tracking-tight text-ink sm:text-[56px]">
          Vos photos, à leur place sur la carte.
        </h1>
        <p className="mt-5 max-w-[52ch] text-lg leading-relaxed text-muted">
          Choisissez un dossier de photos et de vidéos : MetaMap les classe par mois, les place sur une carte grâce à leurs
          coordonnées GPS et vous montre ce que contiennent leurs métadonnées.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-3">
          <Button variant="primary" className="h-11 px-5 text-base" icon={<FolderPlus className="size-5" />} onClick={onAddFolder}>
            Choisir un dossier
          </Button>
          <span className="text-muted">ou glissez-le dans cette fenêtre</span>
        </div>

        <div className="mt-12 flex max-w-[56ch] gap-3 rounded-xl border border-line bg-surface/85 p-4 backdrop-blur-sm">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
          {isDesktopApp ? (
            <p className="text-[15px] leading-relaxed text-muted">
              <strong className="font-semibold text-ink">Vos fichiers restent sur ce Mac.</strong> MetaMap les lit directement sur le
              disque et ne les envoie jamais en ligne. Seuls les fonds de carte et, si vous le souhaitez, le nom des lieux viennent
              d’OpenStreetMap. Les dossiers ajoutés sont rouverts à chaque lancement.
            </p>
          ) : (
            <p className="text-[15px] leading-relaxed text-muted">
              <strong className="font-semibold text-ink">Vos fichiers restent sur cet ordinateur.</strong> Ils sont lus par votre
              navigateur et jamais envoyés en ligne. Seuls les fonds de carte et, si vous le souhaitez, le nom des lieux viennent
              d’OpenStreetMap. Vos favoris, albums et réglages sont mémorisés : rouvrez le même dossier pour les retrouver.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export function EmptyView({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-6 py-24 text-center">
      {icon && <div className="mb-4 text-faint [&_svg]:size-9 [&_svg]:stroke-[1.5]">{icon}</div>}
      <h2 className="font-display text-xl font-semibold tracking-tight text-ink">{title}</h2>
      {children && <p className="mt-2 leading-relaxed text-muted">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function DropOverlay() {
  return (
    <div className="pointer-events-none fixed inset-0 z-[500] flex animate-fade-in items-center justify-center bg-paper/80 p-8 backdrop-blur-sm">
      <div className="flex h-full max-h-[420px] w-full max-w-2xl flex-col items-center justify-center gap-3 rounded-3xl border-2 border-dashed border-accent bg-surface/70 text-center">
        <Upload className="size-10 text-accent" strokeWidth={1.5} />
        <p className="font-display text-2xl font-semibold tracking-tight">Déposez le dossier pour l’ajouter</p>
        <p className="text-muted">Les photos et vidéos qu’il contient seront lues sur {isDesktopApp ? 'ce Mac' : 'cet ordinateur'}.</p>
      </div>
    </div>
  );
}
