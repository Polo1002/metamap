import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** Hauteur de l'en-tête de l'application (barre de recherche ou de sélection), au-dessus de la galerie. */
export const APP_HEADER_HEIGHT = 65;
/** Barre d'état en bas des vues de la galerie (32 px + 1 px de bordure). */
export const STATUS_BAR_HEIGHT = 33;

/** Premier ancêtre qui fait défiler son contenu (le panneau de la carte), sinon la fenêtre (null). */
export function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}

/** Cadre de défilement d'une galerie : le panneau qui la contient, ou la fenêtre sous l'en-tête. */
export function scrollFrame(root: HTMLElement) {
  const scroller = scrollParent(root);
  return {
    target: (scroller ?? window) as HTMLElement | Window,
    /** Haut de la partie visible, en pixels depuis le haut de la galerie. */
    position: () => (scroller ? scroller.getBoundingClientRect().top : APP_HEADER_HEIGHT) - root.getBoundingClientRect().top,
    /** Hauteur visible du cadre. */
    height: () => (scroller ? scroller.clientHeight : window.innerHeight - APP_HEADER_HEIGHT),
    /** Hauteur cachée en haut du cadre (en-tête de l'application). */
    offset: scroller ? 0 : APP_HEADER_HEIGHT,
    /** Fait défiler pour amener la position `y` de la galerie en haut de la partie visible. */
    scrollTo: (y: number) => {
      const delta = y - ((scroller ? scroller.getBoundingClientRect().top : APP_HEADER_HEIGHT) - root.getBoundingClientRect().top);
      if (scroller) scroller.scrollTop += delta;
      else window.scrollTo({ top: window.scrollY + delta });
    },
  };
}

export type ScrollFrame = ReturnType<typeof scrollFrame>;

/**
 * Suit le défilement image par image, sans redessiner la grille : `onChange` reçoit la position et le
 * cadre. Il est aussi appelé au redimensionnement et quand `refresh` change (nouvelle mise en page).
 */
export function useScrollPosition(rootRef: RefObject<HTMLElement | null>, onChange: (position: number, frame: ScrollFrame) => void, refresh?: unknown) {
  const callback = useRef(onChange);
  useLayoutEffect(() => {
    callback.current = onChange;
  });

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const frame = scrollFrame(root);
    let pending = 0;
    const update = () => {
      pending = 0;
      callback.current(frame.position(), frame);
    };
    const schedule = () => {
      if (!pending) pending = requestAnimationFrame(update);
    };
    update();
    frame.target.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(pending);
      frame.target.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [rootRef, refresh]);
}
