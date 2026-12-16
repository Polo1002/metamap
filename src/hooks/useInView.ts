import { useEffect, useState, type RefObject } from 'react';

/**
 * Un seul IntersectionObserver partagé par toutes les vignettes (au lieu d'un par vignette),
 * avec une marge pour préparer les miniatures avant qu'elles n'apparaissent à l'écran.
 */
type Listener = (visible: boolean) => void;

const ROOT_MARGIN = '900px 0px';
let observer: IntersectionObserver | null = null;
const listeners = new Map<Element, Listener>();

function getObserver(): IntersectionObserver {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
    },
    { rootMargin: ROOT_MARGIN },
  );
  return observer;
}

export function useInView(ref: RefObject<Element | null>): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const instance = getObserver();
    listeners.set(element, setVisible);
    instance.observe(element);
    return () => {
      listeners.delete(element);
      instance.unobserve(element);
    };
  }, [ref]);

  return visible;
}
