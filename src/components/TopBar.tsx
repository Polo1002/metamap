import { ArrowDownUp, ChartSpline, CheckSquare, FolderPlus, Menu as MenuIcon, Search, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import type { CopyStatus } from '../hooks/useCopy';
import type { ImportStatus, SortOption } from '../types';
import { formatNumber } from '../lib/format';
import { readingTitle } from '../lib/importQueue';
import { formatRemaining } from '../lib/readingPace';
import { SORT_LABELS } from '../lib/settings';
import { cn, isTyping } from '../lib/utils';
import { isDesktopApp } from '../platform/desktop';
import { Button, IconButton } from './ui/Button';

interface FolderPickerProps {
  onFiles: (files: FileList) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

/** Champ caché de sélection de dossier (attribut non standard webkitdirectory, pris en charge partout). */
export function FolderPicker({ onFiles, inputRef }: FolderPickerProps) {
  useEffect(() => {
    inputRef.current?.setAttribute('webkitdirectory', '');
    inputRef.current?.setAttribute('directory', '');
  }, [inputRef]);

  return (
    <input
      ref={inputRef}
      type="file"
      multiple
      hidden
      onChange={(event) => {
        if (event.target.files && event.target.files.length > 0) onFiles(event.target.files);
        // Permet de choisir à nouveau le même dossier.
        event.target.value = '';
      }}
    />
  );
}

interface TaskProgressProps {
  title: string;
  detail: string;
  /** De 0 à 1 ; null tant que la quantité de travail n'est pas connue. */
  part: number | null;
  cancelLabel: string;
  onCancel: () => void;
  /** Ouvre le panneau Activité. */
  onDetails: () => void;
}

/** Travail long en cours : lecture d'un dossier, copie. */
function TaskProgress({ title, detail, part, cancelLabel, onCancel, onDetails }: TaskProgressProps) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border border-line bg-surface py-1 pr-1 pl-3" role="status">
      <div className="min-w-0">
        <p className="truncate text-sm leading-tight font-medium text-ink">{title}</p>
        <p className="text-[13px] leading-tight text-muted tabular-nums">{detail}</p>
      </div>
      <div className={cn('hidden h-1.5 w-28 overflow-hidden rounded-full bg-surface-3 lg:block', part === null && 'animate-pulse')} aria-hidden>
        <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${(part ?? 0) * 100}%` }} />
      </div>
      <div className="flex">
        <IconButton label="Détails, courbes et file d’attente" onClick={onDetails} className="size-8">
          <ChartSpline />
        </IconButton>
        <IconButton label={cancelLabel} onClick={onCancel} className="size-8">
          <X />
        </IconButton>
      </div>
    </div>
  );
}

function ImportProgress({ status, onCancel, onDetails }: { status: ImportStatus; onCancel: () => void; onDetails: () => void }) {
  const known = status.total > 0;
  const detail = [
    known ? `${formatNumber(status.current, 0)} sur ${formatNumber(status.total, 0)}` : 'Recherche des photos et vidéos…',
    status.remaining !== undefined && `encore ${formatRemaining(status.remaining)}`,
    status.queued > 0 && `${status.queued} en attente`,
  ];
  return (
    <TaskProgress
      title={readingTitle(status)}
      detail={detail.filter(Boolean).join(', ')}
      part={known ? status.current / status.total : null}
      cancelLabel="Arrêter la lecture"
      onCancel={onCancel}
      onDetails={onDetails}
    />
  );
}

interface TopBarProps {
  title: ReactNode;
  query: string;
  onQueryChange: (query: string) => void;
  showSearch: boolean;
  sort: SortOption;
  onSortChange: (sort: SortOption) => void;
  showSort: boolean;
  canSelect: boolean;
  onStartSelection: () => void;
  onAddFolder: () => void;
  onOpenMenu: () => void;
  importStatus: ImportStatus | null;
  onCancelImport: () => void;
  copyStatus: CopyStatus | null;
  onCancelCopy: () => void;
  onDetails: () => void;
}

/** Identifiant du champ de recherche : la palette de commandes y place le curseur. */
export const SEARCH_INPUT_ID = 'recherche';

export default function TopBar(props: TopBarProps) {
  const searchRef = useRef<HTMLInputElement>(null);

  // « / » place le curseur dans la recherche, comme sur la plupart des applications.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === '/' && !isTyping(event.target)) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div data-tauri-drag-region className="flex h-16 items-center gap-3 px-4 sm:px-6 desktop:max-lg:pl-[88px]">
      <IconButton label="Ouvrir la navigation" onClick={props.onOpenMenu} className="lg:hidden">
        <MenuIcon />
      </IconButton>

      <div className={`min-w-0 shrink-0 truncate font-display text-xl font-semibold tracking-tight ${props.showSearch ? 'w-52 max-xl:hidden' : 'max-sm:hidden'}`}>
        {props.title}
      </div>

      {props.showSearch ? (
        <label className="flex h-10 max-w-xl min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-surface px-3 focus-within:border-accent">
          <Search className="size-4 shrink-0 text-faint" aria-hidden />
          <input
            ref={searchRef}
            id={SEARCH_INPUT_ID}
            type="search"
            value={props.query}
            onChange={(event) => props.onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                props.onQueryChange('');
                event.currentTarget.blur();
              }
            }}
            placeholder={isDesktopApp ? 'Rechercher : plage, chien, texte d’un panneau…' : 'Rechercher : nom, dossier, mois, appareil, format…'}
            aria-label="Rechercher dans la bibliothèque"
            className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-faint [&::-webkit-search-cancel-button]:hidden"
          />
          {props.query && (
            <button type="button" aria-label="Effacer la recherche" onClick={() => props.onQueryChange('')} className="rounded p-0.5 text-faint hover:text-ink">
              <X className="size-4" />
            </button>
          )}
        </label>
      ) : (
        <div data-tauri-drag-region className="flex-1 self-stretch" />
      )}

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {props.copyStatus && (
          <TaskProgress
            title={`Copie dans « ${props.copyStatus.folder} »`}
            detail={`${formatNumber(props.copyStatus.files, 0)} sur ${formatNumber(props.copyStatus.totalFiles, 0)}`}
            part={props.copyStatus.part}
            cancelLabel="Arrêter la copie"
            onCancel={props.onCancelCopy}
            onDetails={props.onDetails}
          />
        )}
        {props.importStatus && <ImportProgress status={props.importStatus} onCancel={props.onCancelImport} onDetails={props.onDetails} />}

        {props.showSort && (
          <label className="relative hidden items-center md:flex" title="Trier">
            <ArrowDownUp className="pointer-events-none absolute left-2.5 size-4 text-faint" aria-hidden />
            <select
              value={props.sort}
              onChange={(event) => props.onSortChange(event.target.value as SortOption)}
              aria-label="Trier par"
              className="h-9 appearance-none rounded-lg border border-transparent bg-transparent pr-3 pl-8 text-[15px] text-ink hover:bg-surface-2 focus:border-accent focus:outline-none"
            >
              {(Object.keys(SORT_LABELS) as SortOption[]).map((option) => (
                <option key={option} value={option}>
                  {SORT_LABELS[option]}
                </option>
              ))}
            </select>
          </label>
        )}

        {props.canSelect && (
          <IconButton label="Sélectionner des éléments" onClick={props.onStartSelection}>
            <CheckSquare />
          </IconButton>
        )}

        <Button variant="primary" icon={<FolderPlus className="size-[18px]" />} onClick={props.onAddFolder} title="Ajouter un dossier">
          <span className={props.importStatus || props.copyStatus ? 'hidden' : 'max-sm:hidden'}>Ajouter un dossier</span>
        </Button>
      </div>
    </div>
  );
}
