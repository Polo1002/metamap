import { Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MediaItem } from '../types';
import { useThumbnailUrl } from '../hooks/useThumbnailUrl';
import { normalizeText } from '../lib/format';
import { searchItems } from '../lib/library';
import { parseQuery } from '../lib/searchQuery';
import { cn } from '../lib/utils';
import { Kbd } from './ui/Kbd';

export interface Command {
  id: string;
  label: string;
  section: string;
  icon: ReactNode;
  /** Mots qui la retrouvent aussi (« thème », « nuit »…). */
  keywords?: string;
  shortcut?: string[];
  run: () => void;
}

interface Entry {
  key: string;
  section: string;
  command?: Command;
  item?: MediaItem;
}

const MAX_FILES = 6;

function FileThumb({ item }: { item: MediaItem }) {
  const url = useThumbnailUrl(item, 0);
  return <span className="size-8 shrink-0 overflow-hidden rounded bg-tile">{url && <img src={url} alt="" className="size-full object-cover" />}</span>;
}

/** Note de pertinence : 2 si le libellé commence par la recherche, 1 s'il contient tous les mots, 0 sinon. */
function score(command: Command, words: string[], query: string): number {
  if (words.length === 0) return 1;
  const label = normalizeText(command.label);
  const haystack = `${label} ${normalizeText(command.section)} ${normalizeText(command.keywords ?? '')}`;
  if (!words.every((word) => haystack.includes(word))) return 0;
  return label.startsWith(query) ? 2 : 1;
}

interface CommandPaletteProps {
  commands: Command[];
  /** Éléments où chercher un fichier par son nom. */
  items: MediaItem[];
  onOpenItem: (item: MediaItem) => void;
  onClose: () => void;
}

/** Palette de commandes (⌘K) : aller à une vue ou un album, lancer une action, ouvrir un fichier. */
export function CommandPalette({ commands, items, onOpenItem, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const entries = useMemo<Entry[]>(() => {
    const normalized = normalizeText(query.trim());
    const words = normalized.split(/\s+/).filter(Boolean);
    const matched = commands
      .map((command, index) => ({ command, index, score: score(command, words, normalized) }))
      .filter((entry) => entry.score > 0)
      // Les meilleures d'abord, dans l'ordre des rubriques pour les autres.
      .sort((a, b) => (words.length > 0 ? b.score - a.score : 0) || a.index - b.index);
    const result: Entry[] = matched.map(({ command }) => ({ key: command.id, section: words.length > 0 && matched.length > 0 ? 'Résultats' : command.section, command }));
    if (normalized.length >= 2) {
      for (const item of searchItems(items, parseQuery(query, null)).slice(0, MAX_FILES)) result.push({ key: `file:${item.id}`, section: 'Fichiers', item });
    }
    return result;
  }, [commands, items, query]);

  const current = Math.min(active, entries.length - 1);

  const run = (entry: Entry | undefined) => {
    if (!entry) return;
    onClose();
    if (entry.command) entry.command.run();
    else if (entry.item) onOpenItem(entry.item);
  };

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  return (
    <div className="fixed inset-0 z-[80] flex animate-fade-in items-start justify-center bg-black/35 px-4 pt-[12vh]" onPointerDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Palette de commandes"
        onPointerDown={(event) => event.stopPropagation()}
        className="flex max-h-[70vh] w-full max-w-[620px] animate-scale-in flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
      >
        <label className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4">
          <Search className="size-5 shrink-0 text-faint" />
          <input
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (entries.length === 0) return;
                setActive((current + (event.key === 'ArrowDown' ? 1 : entries.length - 1)) % entries.length);
              } else if (event.key === 'Enter') {
                event.preventDefault();
                run(entries[current]);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onClose();
              }
            }}
            placeholder="Aller à une vue, lancer une action, ouvrir un fichier…"
            aria-label="Rechercher une commande"
            aria-controls="palette-liste"
            aria-activedescendant={entries[current] ? `palette-${current}` : undefined}
            className="min-w-0 flex-1 bg-transparent text-[17px] outline-none placeholder:text-faint"
          />
          <Kbd>Échap</Kbd>
        </label>

        <div ref={listRef} id="palette-liste" role="listbox" aria-label="Commandes" className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-2">
          {entries.length === 0 && <p className="px-3 py-6 text-center text-muted">Aucune commande ni aucun fichier ne correspond à « {query} ».</p>}
          {entries.map((entry, index) => {
            const heading = index === 0 || entry.section !== entries[index - 1].section ? entry.section : null;
            const selected = index === current;
            return (
              <div key={entry.key}>
                {heading && <div className="px-3 pt-2.5 pb-1 text-[13px] font-medium text-faint">{heading}</div>}
                <div
                  id={`palette-${index}`}
                  role="option"
                  aria-selected={selected}
                  data-active={selected}
                  onPointerMove={() => index !== current && setActive(index)}
                  onClick={() => run(entry)}
                  className={cn('flex h-11 cursor-pointer items-center gap-3 rounded-lg px-3 [&_svg]:size-[18px] [&_svg]:shrink-0', selected ? 'bg-accent-soft text-accent' : 'text-ink')}
                >
                  {entry.command ? (
                    <>
                      <span className={cn(!selected && 'text-muted')}>{entry.command.icon}</span>
                      <span className="min-w-0 flex-1 truncate">{entry.command.label}</span>
                      {entry.command.shortcut && (
                        <span className="flex shrink-0 gap-1">
                          {entry.command.shortcut.map((key) => (
                            <Kbd key={key}>{key}</Kbd>
                          ))}
                        </span>
                      )}
                    </>
                  ) : entry.item ? (
                    <>
                      <FileThumb item={entry.item} />
                      <span className="min-w-0 flex-1 truncate">{entry.item.name}</span>
                      <span className={cn('max-w-[40%] shrink truncate text-sm', selected ? 'text-accent/75' : 'text-faint')}>{entry.item.dir || entry.item.root}</span>
                    </>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
