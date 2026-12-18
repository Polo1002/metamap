import { useEffect, useState } from 'react';
import type { SourceFile } from '../types';
import { fromDataTransfer } from '../lib/files';
import { isDesktopApp, onFileDrop } from '../platform/desktop';
import type { ToastInput } from '../components/ui/Toaster';

/**
 * Dossiers déposés sur la fenêtre : le Finder donne leurs chemins à l'application Mac, le
 * navigateur leurs fichiers à la version web. Renvoie vrai pendant le survol (voile « Déposer »).
 */
export function useFolderDrop(options: {
  importFolders: (paths: string[]) => void;
  importSources: (sources: SourceFile[]) => void;
  notify: (toast: ToastInput) => void;
}): boolean {
  const { importFolders, importSources, notify } = options;
  const [dragging, setDragging] = useState(false);

  // Application Mac : le Finder transmet directement les chemins des dossiers déposés.
  useEffect(() => {
    if (!isDesktopApp) return;
    return onFileDrop((event) => {
      if (event.type === 'enter') setDragging(true);
      else if (event.type === 'leave') setDragging(false);
      else {
        setDragging(false);
        importFolders(event.paths);
      }
    });
  }, [importFolders]);

  // Version web : glisser-déposer du navigateur.
  useEffect(() => {
    if (isDesktopApp) return;
    let depth = 0;
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth += 1;
      setDragging(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event) || !event.dataTransfer) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      fromDataTransfer(event.dataTransfer)
        .then((sources) => {
          if (sources.length === 0) notify({ tone: 'info', title: 'Rien à ajouter', description: 'Déposez un dossier contenant des photos ou des vidéos.' });
          else importSources(sources);
        })
        .catch(() => notify({ tone: 'error', title: 'Le dossier déposé n’a pas pu être lu', description: 'Essayez avec le bouton « Ajouter un dossier ».' }));
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [importSources, notify]);

  return dragging;
}
