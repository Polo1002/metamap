import { useEffect, useRef } from 'react';
import { isTyping } from '../lib/utils';
import { isDesktopApp, onMenuCommand } from '../platform/desktop';

export interface AppShortcuts {
  /** Visionneuse ouverte : elle a ses propres touches (seul ⌘Z reste commun). */
  viewerOpen: boolean;
  /** Sélection en cours : Échap la quitte. */
  selecting: boolean;
  onClearSelection: () => void;
  /** ⌘A ; absent quand il n'y a rien à sélectionner. */
  onSelectAll?: () => void;
  /** Taille des vignettes : menu Présentation du Mac, et ⌘+ ⌘− dans la galerie (`resizeByKey`). */
  onResize: (delta: number) => void;
  resizeByKey: boolean;
  onOpenPalette: () => void;
  onShowShortcuts: () => void;
  onUndo: () => void;
  onAddFolder: () => void;
  onRefreshFolders: () => void;
}

/** Ne pas traiter deux fois une commande donnée à la fois par la touche et par le menu du Mac. */
const SAME_COMMAND_MS = 300;

/**
 * Raccourcis de l'application : Échap, ⌘A, ⌘+ et ⌘− dans la galerie, ⌘K (palette), ? (aide),
 * ⌘Z (annuler, partout), et les commandes de la barre de menus du Mac. Les gestionnaires sont lus
 * au moment de la touche : pas besoin de les stabiliser.
 */
export function useAppShortcuts(shortcuts: AppShortcuts) {
  const latest = useRef(shortcuts);
  useEffect(() => {
    latest.current = shortcuts;
  });
  // Dernière commande traitée au clavier (le menu du Mac la reçoit aussi).
  const lastKeyRef = useRef({ command: '', at: 0 });

  useEffect(() => {
    const remember = (command: string) => {
      lastKeyRef.current = { command, at: performance.now() };
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const current = latest.current;
      const mod = event.metaKey || event.ctrlKey;
      const typing = isTyping(event.target);
      const key = event.key.toLowerCase();

      // Galerie : aucune fenêtre ouverte, pas de saisie en cours.
      if (!current.viewerOpen && !typing && !document.querySelector('[role="dialog"]')) {
        if (event.key === 'Escape' && current.selecting) {
          current.onClearSelection();
          return;
        }
        if (mod && key === 'a' && current.onSelectAll) {
          event.preventDefault();
          current.onSelectAll();
          return;
        }
        if (mod && ['=', '+', '-'].includes(event.key) && current.resizeByKey) {
          // Au lieu du zoom de la page : la taille des vignettes.
          event.preventDefault();
          remember('resize');
          current.onResize(event.key === '-' ? -1 : 1);
          return;
        }
      }

      // Partout. La visionneuse n'empêche pas ⌘Z (défaire une mise à la corbeille faite depuis elle).
      const dialog = document.querySelector('[role="dialog"]:not([data-viewer])');
      if (mod && !event.shiftKey && !event.altKey && key === 'k' && !current.viewerOpen) {
        // La palette se ferme elle-même ; ailleurs (dialogue ouvert), ⌘K ne fait rien.
        if (dialog) return;
        event.preventDefault();
        remember('show-palette');
        current.onOpenPalette();
      } else if (mod && !event.shiftKey && key === 'z' && !typing && !dialog) {
        event.preventDefault();
        remember('undo');
        current.onUndo();
      } else if (event.key === '?' && !mod && !typing && !dialog && !current.viewerOpen) {
        event.preventDefault();
        current.onShowShortcuts();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Application Mac : commandes de la barre de menus.
  useEffect(() => {
    if (!isDesktopApp) return;
    return onMenuCommand((command) => {
      const current = latest.current;
      // Le raccourci clavier a peut-être déjà été traité par la page : pas de double action.
      const handledByKey = (name: string) => lastKeyRef.current.command === name && performance.now() - lastKeyRef.current.at < SAME_COMMAND_MS;
      if (command === 'add-folder') current.onAddFolder();
      else if (command === 'refresh-folders') current.onRefreshFolders();
      else if (command === 'show-shortcuts') current.onShowShortcuts();
      else if (command === 'show-palette') {
        if (!handledByKey('show-palette')) current.onOpenPalette();
      } else if (command === 'undo') {
        if (handledByKey('undo')) return;
        // Dans un champ de texte, « Annuler » défait la saisie.
        if (isTyping(document.activeElement)) document.execCommand('undo');
        else current.onUndo();
      } else if (!handledByKey('resize')) {
        current.onResize(command === 'tiles-larger' ? 1 : -1);
      }
    });
  }, []);
}
