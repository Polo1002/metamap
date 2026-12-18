import { isDesktopApp } from '../platform/desktop';
import { EmptyView } from './EmptyStates';
import { Button } from './ui/Button';

/** Une page qui plante : message et bouton pour réessayer, le reste de l'application continue. */
export function ViewFallback({ error, resetErrorBoundary }: { error: unknown; resetErrorBoundary: () => void }) {
  return (
    <EmptyView
      title="Cette page n’a pas pu s’afficher"
      action={
        <Button variant="primary" onClick={resetErrorBoundary}>
          Réessayer
        </Button>
      }
    >
      {error instanceof Error ? error.message : 'Erreur inconnue.'}
    </EmptyView>
  );
}

/** Un élément que la visionneuse ne sait pas afficher. */
export function ViewerFallback({ resetErrorBoundary }: { error: unknown; resetErrorBoundary: () => void }) {
  return (
    <div role="alertdialog" className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-[#0d100f] p-6 text-center text-white">
      <p className="font-display text-2xl font-semibold tracking-tight">Cet élément n’a pas pu s’afficher</p>
      <p className="max-w-md text-white/65">Le fichier est peut-être endommagé ou dans un format que {isDesktopApp ? 'MetaMap' : 'le navigateur'} ne lit pas.</p>
      <Button variant="primary" onClick={resetErrorBoundary}>
        Revenir à la galerie
      </Button>
    </div>
  );
}
