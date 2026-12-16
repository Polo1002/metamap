import { ChevronRight, Folder, FolderMinus, FolderPlus, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { MediaItem } from '../types';
import { formatBytes, formatCount } from '../lib/format';
import { buildFolderTree, type FolderNode } from '../lib/library';
import { isExcluded, isUnder } from '../lib/paths';
import { cn } from '../lib/utils';
import { EmptyView } from './EmptyStates';
import { Button } from './ui/Button';
import { Switch } from './ui/Switch';

interface FoldersViewProps {
  items: MediaItem[];
  excluded: string[];
  onSetExcluded: (dir: string, excluded: boolean) => void;
  onRemoveRoot: (root: string) => void;
  onAddFolder: () => void;
}

function FolderRow({
  node,
  depth,
  excluded,
  expanded,
  onToggleExpanded,
  onSetExcluded,
}: {
  node: FolderNode;
  depth: number;
  excluded: string[];
  expanded: ReadonlySet<string>;
  onToggleExpanded: (path: string) => void;
  onSetExcluded: (dir: string, value: boolean) => void;
}) {
  const isOpen = expanded.has(node.path);
  const hiddenHere = excluded.includes(node.path);
  const hiddenByParent = !hiddenHere && isExcluded(node.path, excluded);
  const shown = !hiddenHere && !hiddenByParent;

  return (
    <li>
      <div className={cn('flex h-11 items-center gap-2 rounded-lg pr-2 hover:bg-surface-2', !shown && 'text-faint')} style={{ paddingLeft: 8 + depth * 20 }}>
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
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export default function FoldersView({ items, excluded, onSetExcluded, onRemoveRoot, onAddFolder }: FoldersViewProps) {
  const tree = useMemo(() => buildFolderTree(items), [items]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(tree.map((node) => node.path)));

  const toggleExpanded = (path: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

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
        Masquez un dossier pour le retirer de la galerie et de la carte sans le décharger. Pour prendre en compte des fichiers
        ajoutés ou supprimés sur le disque, ouvrez à nouveau le dossier : seuls les changements sont relus.
      </p>

      <div className="flex flex-col gap-5">
        {tree.map((root) => {
          const hiddenCount = items.filter((item) => isUnder(item.id, root.path) && isExcluded(item.id, excluded)).length;
          return (
            <section key={root.path} className="rounded-2xl border border-line bg-surface">
              <header className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4">
                <div className="min-w-0 flex-1">
                  <h2 className="truncate font-display text-xl font-semibold tracking-tight">{root.name}</h2>
                  <p className="text-sm text-muted tabular-nums">
                    {formatCount(root.count, 'élément')}, {formatBytes(root.size)}
                    {hiddenCount > 0 && `, dont ${hiddenCount.toLocaleString('fr-FR')} masqué${hiddenCount > 1 ? 's' : ''}`}
                  </p>
                </div>
                <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} onClick={onAddFolder} title="Rouvrez ce dossier pour l’actualiser">
                  Actualiser
                </Button>
                <Button size="sm" variant="danger-soft" icon={<FolderMinus className="size-4" />} onClick={() => onRemoveRoot(root.path)}>
                  Retirer
                </Button>
              </header>
              <ul className="p-2">
                <FolderRow node={root} depth={0} excluded={excluded} expanded={expanded} onToggleExpanded={toggleExpanded} onSetExcluded={onSetExcluded} />
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
