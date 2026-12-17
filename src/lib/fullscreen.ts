import { isDesktopApp, isWindowFullscreen, onWindowResized, setWindowFullscreen } from '../platform/desktop';

/**
 * Plein écran commun aux deux versions : la fenêtre de l'application sur Mac, la page dans un navigateur.
 */

export async function setFullscreen(on: boolean): Promise<void> {
  if (isDesktopApp) return setWindowFullscreen(on);
  if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen?.();
  else if (!on && document.fullscreenElement) await document.exitFullscreen();
}

export async function isFullscreen(): Promise<boolean> {
  return isDesktopApp ? isWindowFullscreen() : document.fullscreenElement !== null;
}

/** Prévient quand on entre en plein écran ou qu'on en sort (y compris par le menu ou la touche Échap). */
export function onFullscreenChange(handler: (on: boolean) => void): () => void {
  if (isDesktopApp) {
    return onWindowResized(() => {
      void isWindowFullscreen().then(handler);
    });
  }
  const listener = () => handler(document.fullscreenElement !== null);
  document.addEventListener('fullscreenchange', listener);
  return () => document.removeEventListener('fullscreenchange', listener);
}
