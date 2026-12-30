import { ChevronRight, Folder } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { formatCount } from '../../lib/format';
import type { FolderNode } from '../../lib/library';
import { cn } from '../../lib/utils';

interface FolderTreeProps {
  tree: readonly FolderNode[];
  /** Dossiers à montrer dépliés à l'ouverture : ceux qui ont une règle. */
  marked: readonly string[];
  /** Réglage du dossier, au bout de sa ligne. */
  children: (node: FolderNode) => ReactNode;
}

/** Arborescence à déplier, avec un réglage par dossier. */
export function FolderTree({ tree, marked, children }: FolderTreeProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => {
    const open = new Set<string>();
    for (const dir of marked) for (let index = dir.indexOf('/'); index !== -1; index = dir.indexOf('/', index + 1)) open.add(dir.slice(0, index));
    // Un seul dossier ouvert : on montre tout de suite ce qu'il contient.
    if (tree.length === 1) open.add(tree[0].path);
    return open;
  });

  const toggle = (path: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  const rows = (nodes: readonly FolderNode[], depth: number): ReactNode =>
    nodes.map((node) => {
      const isOpen = expanded.has(node.path);
      return (
        <li key={node.path}>
          <div className="flex min-h-11 items-center gap-2 border-b border-line pr-1" style={{ paddingLeft: depth * 20 }}>
            {node.children.length > 0 ? (
              <button
                type="button"
                aria-label={isOpen ? `Replier ${node.name}` : `Déplier ${node.name}`}
                aria-expanded={isOpen}
                onClick={() => toggle(node.path)}
                className="flex size-7 shrink-0 items-center justify-center rounded text-faint hover:text-ink"
              >
                <ChevronRight className={cn('size-4 transition-transform', isOpen && 'rotate-90')} />
              </button>
            ) : (
              <span className="size-7 shrink-0" />
            )}
            <Folder className="size-[18px] shrink-0 text-muted" aria-hidden />
            <span className="min-w-0 flex-1 truncate" title={node.path}>
              {node.name}
            </span>
            <span className="hidden text-[13px] text-muted tabular-nums sm:inline">{formatCount(node.count, 'élément')}</span>
            {children(node)}
          </div>
          {isOpen && node.children.length > 0 && <ul>{rows(node.children, depth + 1)}</ul>}
        </li>
      );
    });

  return <ul className="scrollbar-thin max-h-[46vh] overflow-y-auto overscroll-contain border-t border-line">{rows(tree, 0)}</ul>;
}
