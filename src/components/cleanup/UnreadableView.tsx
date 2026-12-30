import { Check, ChevronLeft, FileWarning, FolderSearch, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useRetryUnreadable } from '../../hooks/useCleanup';
import { formatBytes, formatCount } from '../../lib/format';
import { basename, dirname } from '../../lib/paths';
import { cn } from '../../lib/utils';
import { isDesktopApp, revealInFinder } from '../../platform/desktop';
import type { MediaItem, SourceFile } from '../../types';
import { EmptyView } from '../EmptyStates';
import type { SelectGesture } from '../Gallery';
import { Button, IconButton } from '../ui/Button';
import { useToast } from '../ui/Toaster';

const PAGE = 200;

/** Pourquoi le fichier est là, et ce qu'on peut en attendre. */
function reasonOf({ size, kind, ext }: MediaItem): string {
  const format = ext.toUpperCase();
  if (size === 0) return 'Fichier vide : il ne contient rien.';
  return kind === 'video' ? `Vidéo ${format} que macOS ne sait pas ouvrir. Un autre lecteur, comme VLC, y arrive peut-être.` : `Image ${format} abîmée, ou d’un format que macOS ne connaît pas.`;
}

interface UnreadableViewProps {
  items: MediaItem[];
  unopened: readonly SourceFile[];
  selection: ReadonlySet<string> | null;
  onToggleSelect: (item: MediaItem, gesture: SelectGesture) => void;
  onSelectAll: () => void;
  onBack: () => void;
}

/** Fichiers illisibles : seulement ici, ni dans la galerie ni sur la carte. */
export function UnreadableView({ items, unopened, selection, onToggleSelect, onSelectAll, onBack }: UnreadableViewProps) {
  const retry = useRetryUnreadable();
  const notify = useToast();
  const [shown, setShown] = useState(PAGE);
  const total = items.length + unopened.length;

  const tryAgain = () =>
    void retry().then(
      () => notify({ tone: 'info', title: 'Nouvel essai lancé', description: 'Ces fichiers repassent par l’analyse. Ceux qui restent illisibles reviendront ici.' }),
      () => notify({ tone: 'error', title: 'Le nouvel essai n’a pas pu commencer' }),
    );

  return (
    <div className="px-4 pt-1 pb-16 sm:px-6">
      <div className="mb-3 flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2 select-none">
        <Button size="sm" variant="ghost" className="-ml-3" icon={<ChevronLeft className="size-4" />} onClick={onBack}>
          Ménage
        </Button>
        {total > 0 && (
          <div className="ml-auto flex gap-2">
            {isDesktopApp && items.some(({ size }) => size > 0) && (
              <Button size="sm" icon={<RefreshCw className="size-4" />} onClick={tryAgain}>
                Réessayer
              </Button>
            )}
            {items.length > 0 && (
              <Button size="sm" onClick={onSelectAll}>
                Tout sélectionner
              </Button>
            )}
          </div>
        )}
      </div>
      {total === 0 ? (
        <EmptyView icon={<FileWarning />} title="Aucun fichier illisible">
          Tous les fichiers de vos dossiers s’ouvrent.
        </EmptyView>
      ) : (
        <>
          <p className="mb-5 max-w-[68ch] leading-relaxed text-muted">
            Ces fichiers ne s’affichent nulle part ailleurs dans MetaMap. Illisible ne veut pas toujours dire perdu : avant de supprimer, essayez de les ouvrir avec une autre application.
          </p>
          <ul className="border-t border-line">
            {items.slice(0, shown).map((item) => {
              const checked = selection?.has(item.id) ?? false;
              return (
                <li key={item.id} className={cn('flex min-h-14 items-center gap-3 border-b border-line px-2 py-2', checked && 'bg-accent-soft/50')}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    aria-label={`Sélectionner ${item.name}`}
                    onClick={(event) => onToggleSelect(item, { shiftKey: event.shiftKey })}
                    className={cn('flex size-5 shrink-0 items-center justify-center rounded border', checked ? 'border-accent bg-accent text-on-accent' : 'border-line-strong bg-surface')}
                  >
                    {checked && <Check className="size-3.5" strokeWidth={3} />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium" title={item.id}>
                      {item.name} <span className="font-normal text-muted">dans {item.dir || item.root}</span>
                    </p>
                    <p className="text-sm text-muted">{reasonOf(item)}</p>
                  </div>
                  <span className="text-sm text-muted tabular-nums">{formatBytes(item.size)}</span>
                  {item.file.path && (
                    <IconButton label={`Afficher ${item.name} dans le Finder`} onClick={() => void revealInFinder(item.file.path!)}>
                      <FolderSearch />
                    </IconButton>
                  )}
                </li>
              );
            })}
            {unopened.slice(0, shown).map(({ path, file }) => (
              <li key={path} className="flex min-h-14 items-center gap-3 border-b border-line px-2 py-2">
                <span className="size-5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium" title={path}>
                    {basename(path)} <span className="font-normal text-muted">dans {dirname(path)}</span>
                  </p>
                  <p className="text-sm text-muted">MetaMap n’a pas pu l’ouvrir : fichier abîmé, accès refusé ou erreur du disque.</p>
                </div>
                <span className="text-sm text-muted tabular-nums">{formatBytes(file.size)}</span>
                {file.path && (
                  <IconButton label={`Afficher ${basename(path)} dans le Finder`} onClick={() => void revealInFinder(file.path!)}>
                    <FolderSearch />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
          {shown < Math.max(items.length, unopened.length) && (
            <Button className="mt-4" onClick={() => setShown((count) => count + PAGE)}>
              Afficher la suite ({formatCount(total, 'fichier')} en tout)
            </Button>
          )}
        </>
      )}
    </div>
  );
}
