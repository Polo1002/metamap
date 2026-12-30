import { describe, expect, it, vi } from 'vitest';
import { buildPaletteCommands, type CommandContext } from './commands';

const context = (extra: Partial<CommandContext> = {}): CommandContext => ({
  albums: [],
  undoLabel: null,
  desktop: false,
  hasFolders: false,
  hasLibrary: false,
  isGalleryView: true,
  isPlaces: false,
  shownCount: 0,
  filtersActive: false,
  sort: 'date-desc',
  theme: 'auto',
  go: vi.fn(),
  undo: vi.fn(),
  addFolder: vi.fn(),
  refreshFolders: vi.fn(),
  focusSearch: vi.fn(),
  selectAll: vi.fn(),
  exportView: vi.fn(),
  createAlbum: vi.fn(),
  clearFilters: vi.fn(),
  setSort: vi.fn(),
  resizeTiles: vi.fn(),
  setTheme: vi.fn(),
  showShortcuts: vi.fn(),
  showActivity: vi.fn(),
  ...extra,
});

describe('buildPaletteCommands', () => {
  it('ne propose que ce qui est possible sans bibliothèque', () => {
    const ids = buildPaletteCommands(context()).map((command) => command.id);
    expect(ids).toContain('go:cleanup');
    expect(ids).toContain('go:duplicates');
    expect(ids).toContain('add-folder');
    expect(ids).not.toContain('search');
    expect(ids).not.toContain('select-all');
    expect(ids).not.toContain('refresh');
    expect(ids.filter((id) => id.startsWith('theme:'))).toEqual(['theme:light', 'theme:dark']);
  });

  it('propose l’annulation, le tri et la sélection dans une galerie remplie', () => {
    const ctx = context({ hasLibrary: true, shownCount: 12, undoLabel: 'Mise à la corbeille de 3 éléments', albums: [{ id: 'a', name: 'Noël', mediaIds: [] }] });
    const commands = buildPaletteCommands(ctx);
    expect(commands.find((command) => command.id === 'undo')?.label).toBe('Annuler : mise à la corbeille de 3 éléments');
    expect(commands.some((command) => command.id === 'sort:date-desc')).toBe(false);
    expect(commands.find((command) => command.id === 'export-view')?.label).toBe('Exporter les informations de cette vue (12 éléments)…');
    commands.find((command) => command.id === 'go:album:a')?.run();
    expect(ctx.go).toHaveBeenCalledWith('album:a');
    commands.find((command) => command.id === 'sort:name-asc')?.run();
    expect(ctx.setSort).toHaveBeenCalledWith('name-asc');
  });
});
