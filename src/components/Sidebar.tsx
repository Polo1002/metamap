import { BrushCleaning, Clock, Compass, Film, Folder, FolderOpen, Image, Images, Map as MapIcon, Monitor, Plus, Settings as SettingsIcon, Star, Trash2, type LucideIcon } from 'lucide-react';
import { useEffect } from 'react';
import type { Album, CoreViewId, NavItemConfig, NavSection, ViewId } from '../types';
import { formatBytes, formatCount } from '../lib/format';
import { NAV_LABELS, NAV_SECTION_LABELS } from '../lib/settings';
import { cn } from '../lib/utils';
import { ActivityButton } from './activity/ActivityPanel';
import { Logo } from './Brand';
import { IconButton } from './ui/Button';

export const NAV_ICONS: Record<CoreViewId, LucideIcon> = {
  all: Images,
  explore: Compass,
  folders: Folder,
  recent: Clock,
  favorites: Star,
  screenshots: Monitor,
  places: MapIcon,
  photos: Image,
  videos: Film,
  cleanup: BrushCleaning,
  trash: Trash2,
};

interface SidebarProps {
  view: ViewId;
  nav: NavItemConfig[];
  counts: Partial<Record<CoreViewId, number>>;
  albums: Album[];
  albumCounts: Map<string, number>;
  library: { count: number; size: number };
  open: boolean;
  onNavigate: (view: ViewId) => void;
  onCreateAlbum: () => void;
  onClose: () => void;
  /** Ouvre le panneau Activité. */
  onDetails: () => void;
  /** Glisser de vignettes en cours : les cibles possibles se signalent, celle survolée ressort. */
  dragActive?: boolean;
  dropOver?: string | null;
}

/** Cibles d'un glisser de vignettes dans la navigation. */
const DROP_VIEWS: Partial<Record<ViewId, string>> = { favorites: 'favorites', trash: 'trash' };

interface NavButtonProps {
  active: boolean;
  icon: LucideIcon;
  label: string;
  count?: number;
  onClick: () => void;
  /** Valeur `data-drop` : on peut y déposer des vignettes. */
  drop?: string;
  dragActive?: boolean;
  dropOver?: string | null;
}

function NavButton({ active, icon: Icon, label, count, onClick, drop, dragActive, dropOver }: NavButtonProps) {
  const target = dragActive && drop !== undefined;
  const over = target && dropOver === drop;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      data-drop={drop}
      className={cn(
        'group flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] transition-colors',
        over
          ? 'bg-accent-soft font-semibold text-accent shadow-[0_0_0_2px_var(--color-accent)]'
          : target
            ? 'text-ink shadow-[inset_0_0_0_1px_var(--color-line-strong)]'
            : active
              ? 'bg-surface font-semibold text-ink shadow-[0_0_0_1px_var(--color-line)]'
              : 'text-muted hover:bg-surface-2 hover:text-ink',
      )}
    >
      <Icon className={cn('size-[18px] shrink-0', active || over ? 'text-accent' : 'text-faint group-hover:text-muted')} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && count > 0 && <span className="text-[13px] text-faint tabular-nums">{count.toLocaleString('fr-FR')}</span>}
    </button>
  );
}

export default function Sidebar({ view, nav, counts, albums, albumCounts, library, open, onNavigate, onCreateAlbum, onClose, onDetails, dragActive, dropOver }: SidebarProps) {
  const sections: NavSection[] = ['main', 'collections', 'bottom'];

  // Sur petit écran, le menu s'ouvre par-dessus la page : Échap le referme.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const navigate = (target: ViewId) => {
    onNavigate(target);
    onClose();
  };

  return (
    <>
      {open && <div className="fixed inset-0 z-40 animate-fade-in bg-black/40 lg:hidden" onClick={onClose} aria-hidden />}
      <aside
        aria-label="Navigation"
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-[248px] shrink-0 flex-col select-none border-r border-line bg-paper transition-transform duration-200 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0',
          open ? 'translate-x-0 shadow-2xl' : '-translate-x-full',
        )}
      >
        {/* Application Mac : les boutons de la fenêtre occupent le coin ; la bande sert aussi à déplacer la fenêtre. */}
        <div data-tauri-drag-region className="flex h-16 shrink-0 items-center gap-2.5 px-5 desktop:pl-[88px]">
          <Logo />
          <span className="font-display text-[21px] font-semibold tracking-tight">MetaMap</span>
        </div>

        <nav className="scrollbar-thin flex-1 overflow-y-auto px-3 pb-4">
          {sections.map((section) => {
            const entries = nav.filter((item) => item.section === section && item.visible);
            if (entries.length === 0) return null;
            return (
              <div key={section} className="mt-3 first:mt-1">
                {section !== 'main' && <h3 className="px-3 pt-2 pb-1.5 text-[13px] font-medium text-faint">{NAV_SECTION_LABELS[section]}</h3>}
                <div className="flex flex-col gap-0.5">
                  {entries.map((item) => (
                    <NavButton
                      key={item.id}
                      active={view === item.id || (item.id === 'explore' && view.startsWith('collection:')) || (item.id === 'cleanup' && view.startsWith('cleanup:'))}
                      icon={NAV_ICONS[item.id]}
                      label={NAV_LABELS[item.id]}
                      count={item.id === 'folders' || item.id === 'places' || item.id === 'cleanup' ? undefined : counts[item.id]}
                      onClick={() => navigate(item.id)}
                      drop={view === item.id ? undefined : DROP_VIEWS[item.id]}
                      dragActive={dragActive}
                      dropOver={dropOver}
                    />
                  ))}
                </div>
              </div>
            );
          })}

          <div className="mt-3">
            <div className="flex items-center justify-between pr-1 pl-3">
              <h3 className="pt-2 pb-1.5 text-[13px] font-medium text-faint">Albums</h3>
              <IconButton
                label="Créer un album"
                onClick={onCreateAlbum}
                data-drop="new-album"
                className={cn('size-7 [&_svg]:size-4', dragActive && 'text-ink', dropOver === 'new-album' && 'bg-accent-soft text-accent shadow-[0_0_0_2px_var(--color-accent)]')}
              >
                <Plus />
              </IconButton>
            </div>
            {albums.length === 0 ? (
              <button
                type="button"
                onClick={onCreateAlbum}
                data-drop="new-album"
                className={cn(
                  'w-full rounded-lg px-3 py-1.5 text-left text-sm text-faint hover:bg-surface-2 hover:text-muted',
                  dragActive && 'text-muted shadow-[inset_0_0_0_1px_var(--color-line-strong)]',
                  dropOver === 'new-album' && 'bg-accent-soft text-accent shadow-[0_0_0_2px_var(--color-accent)]',
                )}
              >
                Regroupez vos photos préférées dans un album.
              </button>
            ) : (
              <div className="flex flex-col gap-0.5">
                {albums.map((album) => (
                  <NavButton
                    key={album.id}
                    active={view === `album:${album.id}`}
                    icon={FolderOpen}
                    label={album.name}
                    count={albumCounts.get(album.id)}
                    onClick={() => navigate(`album:${album.id}`)}
                    drop={view === `album:${album.id}` ? undefined : `album:${album.id}`}
                    dragActive={dragActive}
                    dropOver={dropOver}
                  />
                ))}
              </div>
            )}
          </div>
        </nav>

        <div className="shrink-0 border-t border-line px-3 py-3">
          <ActivityButton onOpen={onDetails} />
          <NavButton active={view === 'settings'} icon={SettingsIcon} label="Réglages" onClick={() => navigate('settings')} />
          <p className="mt-2 px-3 text-[13px] leading-snug text-faint">
            {library.count > 0 ? `${formatCount(library.count, 'élément')}, ${formatBytes(library.size)}` : 'Aucun dossier chargé'}
          </p>
        </div>
      </aside>
    </>
  );
}
