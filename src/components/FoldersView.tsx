import { ChevronRight, Folder, FolderMinus, FolderPlus, FolderSearch, FolderTree, FolderX, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { MediaItem } from '../types';
import { formatBytes, formatCount } from '../lib/format';
import { buildFolderTree, type FolderNode } from '../lib/library';
import { isExcluded, isUnder } from '../lib/paths';
import { cn } from '../lib/utils';
import { EmptyView } from './EmptyStates';
import { Button } from './ui/Button';
import { Switch } from './ui/Switch';
import type { FolderProblem, LinkedFolder } from '../hooks/useLibrary';
import type { Organizer } from '../hooks/library/useOrganizer';
import { isDesktopApp } from '../platform/desktop';
import { OrganizeHistory, OrganizeProgress } from './organize/OrganizeHistory';
import OrganizeView from './organize/OrganizeView';

interface FoldersViewProps {
  items: MediaItem[];
  excluded: string[];
  onSetExcluded: (dir: string, excluded: boolean) => void;
  onRemoveRoot: (root: string) => void;
  onAddFolder: () => void;
  /** Application Mac : dossiers suivis sur le disque. */
  folders?: LinkedFolder[];
  missing?: ReadonlyMap<string, FolderProblem>;
  onRefreshFolder?: (path: string) => void;
  onRevealFolder?: (path: string) => void;
  onForgetFolder?: (path: string) => void;
  /** Application Mac : rangement en vrais dossiers. `reading` : une lecture est en cours. */
  organizer?: Organizer;
  reading?: boolean;
}

function FolderRow({
  node,
  depth,
  excluded,
  expanded,
  onToggleExpanded,
  onSetExcluded,
  onOrganize,
}: {
  node: FolderNode;
  depth: number;
  excluded: string[];
  expanded: ReadonlySet<string>;
  onToggleExpanded: (path: string) => void;
  onSetExcluded: (dir: string, value: boolean) => void;
  onOrganize?: (dir: string) => void;
}) {
  const isOpen = expanded.has(node.path);
  const hiddenHere = excluded.includes(node.path);
  const hiddenByParent = !hiddenHere && isExcluded(node.path, excluded);
  const shown = !hiddenHere && !hiddenByParent;

  return (
    <li>
      <div className={cn('group flex h-11 items-center gap-2 rounded-lg pr-2 hover:bg-surface-2', !shown && 'text-faint')} style={{ paddingLeft: 8 + depth * 20 }}>
        {node.children.length > 0 ? (
          <button
            type="button"
            aria-label={isOpen ? `Replier ${node.name}` : `Déplier ${node.name}`}
            aria-expanded={isOpen}
            onClick={() => onToggleExpanded(node.path)}
            className="flex size-6 items-center justify-center rounded text-faint hover:text-ink"
          >
            <ChevronRight className={cn('size-4 transition-transform', isOpen && 'rotate-90')} />
          </button>
        ) : (
          <span className="size-6" />
        )}
        <Folder className={cn('size-[18px] shrink-0', shown ? 'text-muted' : 'text-faint')} />
        <span className={cn('min-w-0 flex-1 truncate', !shown && 'line-through decoration-line-strong')}>{node.name}</span>
        {onOrganize && shown && (
          <Button size="sm" variant="ghost" className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => onOrganize(node.path)}>
            Ranger…
          </Button>
        )}
        <span className="hidden text-sm text-muted tabular-nums sm:inline">{formatCount(node.count, 'élément')}</span>
        <span className="hidden w-20 text-right text-sm text-faint tabular-nums md:inline">{formatBytes(node.size)}</span>
        <span className="ml-2" title={hiddenByParent ? 'Un dossier parent est masqué' : undefined}>
          <Switch checked={shown} disabled={hiddenByParent} label={shown ? `Masquer ${node.name}` : `Afficher ${node.name}`} onChange={(value) => onSetExcluded(node.path, !value)} />
        </span>
      </div>
      {isOpen && node.children.length > 0 && (
        <ul>
          {node.children.map((child) => (
            <FolderRow
              key={child.path}
              node={child}
              depth={depth + 1}
              excluded={excluded}
              expanded={expanded}
              onToggleExpanded={onToggleExpanded}
              onSetExcluded={onSetExcluded}
              onOrganize={onOrganize}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

const PROBLEM_REASONS: Record<FolderProblem, string> = {
  missing: 'Introuvable : le disque est peut-être débranché.',
  denied: 'Accès refusé par macOS : autorisez MetaMap dans Réglages Système > Confidentialité et sécurité > Fichiers et dossiers.',
  unreadable: 'Erreur de lecture : vérifiez le disque.',
};

function MissingFolders({ folders, missing, onForget }: { folders: LinkedFolder[]; missing?: ReadonlyMap<string, FolderProblem>; onForget?: (path: string) => void }) {
  if (folders.length === 0) return null;
  return (
    <section className="rounded-2xl border border-danger/30 bg-danger-soft/40 px-5 py-4">
      <h2 className="font-display text-lg font-semibold tracking-tight">{folders.length > 1 ? 'Dossiers non lus' : 'Dossier non lu'}</h2>
      <p className="mt-1 max-w-[64ch] text-sm leading-relaxed text-muted">
        Vos favoris, albums et lieux sont conservés. Une fois le problème réglé, actualisez les dossiers (⌘R), ou arrêtez de les suivre.
      </p>
      <ul className="mt-3 flex flex-col gap-2">
        {folders.map((folder) => (
          <li key={folder.path} className="flex flex-wrap items-center gap-3">
            <FolderX className="size-[18px] shrink-0 text-danger" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{folder.label}</p>
              <p className="truncate text-sm text-muted">{folder.path}</p>
              <p className="text-sm text-muted">{PROBLEM_REASONS[missing?.get(folder.path) ?? 'missing']}</p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => onForget?.(folder.path)}>
              Ne plus suivre
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function FoldersView({
  items,
  excluded,
  onSetExcluded,
  onRemoveRoot,
  onAddFolder,
  folders = [],
  missing,
  onRefreshFolder,
  onRevealFolder,
  onForgetFolder,
  organizer,
  reading = false,
}: FoldersViewProps) {
  const tree = useMemo(() => buildFolderTree(items), [items]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(tree.map((node) => node.path)));

  const toggleExpanded = (path: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  /** Dossier dont on prépare le rangement. */
  const [organizing, setOrganizing] = useState<string | null>(null);

  const missingFolders = folders.filter((folder) => missing?.has(folder.path));
  const linkedByLabel = new Map(folders.map((folder) => [folder.label, folder]));

  if (organizer && organizing) {
    return (
      <OrganizeView
        key={organizing}
        dir={organizing}
        items={items}
        folders={folders}
        excluded={excluded}
        organizer={organizer}
        reading={reading}
        onOpen={setOrganizing}
        onClose={() => setOrganizing(null)}
      />
    );
  }

  if (tree.length === 0 && missingFolders.length > 0) {
    return (
      <div className="mx-auto max-w-4xl px-4 pt-2 pb-16 sm:px-6">
        <MissingFolders folders={missingFolders} missing={missing} onForget={onForgetFolder} />
      </div>
    );
  }

  if (tree.length === 0) {
    return (
      <EmptyView
        icon={<Folder />}
        title="Aucun dossier chargé"
        action={
          <Button variant="primary" icon={<FolderPlus className="size-[18px]" />} onClick={onAddFolder}>
            Ajouter un dossier
          </Button>
        }
      >
        Les dossiers que vous ouvrez apparaissent ici. Vous pourrez masquer les sous-dossiers qui ne vous intéressent pas.
      </EmptyView>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 pt-2 pb-16 sm:px-6">
      <p className="mb-6 max-w-[64ch] leading-relaxed text-muted">
        {isDesktopApp
          ? 'MetaMap rouvre ces dossiers à chaque lancement et ne relit que les fichiers ajoutés ou modifiés. Masquez un sous-dossier pour le retirer de la galerie et de la carte sans toucher aux fichiers. Le dossier Bibliothèque de macOS (Library), réservé aux applications, n’est pas lu : ajoutez à part iCloud Drive ou Google Drive, qui s’y trouvent.'
          : 'Masquez un dossier pour le retirer de la galerie et de la carte sans le décharger. Pour prendre en compte des fichiers ajoutés ou supprimés sur le disque, ouvrez à nouveau le dossier : seuls les changements sont relus.'}
      </p>

      <div className="flex flex-col gap-5">
        <MissingFolders folders={missingFolders} missing={missing} onForget={onForgetFolder} />
        {organizer?.status && <OrganizeProgress status={organizer.status} onCancel={organizer.cancel} />}
        {tree.map((root) => {
          const hiddenCount = items.filter((item) => isUnder(item.id, root.path) && isExcluded(item.id, excluded)).length;
          const linked = linkedByLabel.get(root.path);
          return (
            <section key={root.path} className="rounded-2xl border border-line bg-surface">
              <header className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4">
                <div className="min-w-0 flex-1">
                  <h2 className="truncate font-display text-xl font-semibold tracking-tight">{root.name}</h2>
                  <p className="text-sm text-muted tabular-nums">
                    {formatCount(root.count, 'élément')}, {formatBytes(root.size)}
                    {hiddenCount > 0 && `, dont ${hiddenCount.toLocaleString('fr-FR')} masqué${hiddenCount > 1 ? 's' : ''}`}
                  </p>
                  {linked && <p className="truncate text-sm text-faint" title={linked.path}>{linked.path}</p>}
                </div>
                {linked ? (
                  <>
                    {organizer && !missing?.has(linked.path) && (
                      <Button size="sm" variant="secondary" icon={<FolderTree className="size-4" />} onClick={() => setOrganizing(root.path)} title="Répartir les photos dans des dossiers par date et par lieu">
                        Ranger…
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" icon={<FolderSearch className="size-4" />} onClick={() => onRevealFolder?.(linked.path)}>
                      Afficher dans le Finder
                    </Button>
                    <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} onClick={() => onRefreshFolder?.(linked.path)} title="Relire les fichiers ajoutés, modifiés ou supprimés">
                      Actualiser
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} onClick={onAddFolder} title="Rouvrez ce dossier pour l’actualiser">
                    Actualiser
                  </Button>
                )}
                <Button size="sm" variant="danger-soft" icon={<FolderMinus className="size-4" />} onClick={() => onRemoveRoot(root.path)}>
                  Retirer
                </Button>
              </header>
              <ul className="p-2">
                <FolderRow node={root} depth={0} excluded={excluded} expanded={expanded} onToggleExpanded={toggleExpanded} onSetExcluded={onSetExcluded} onOrganize={organizer && linked && !missing?.has(linked.path) ? setOrganizing : undefined} />
              </ul>
            </section>
          );
        })}
        {organizer && <OrganizeHistory organizer={organizer} />}
      </div>
    </div>
  );
}
