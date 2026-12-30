import { X } from 'lucide-react';
import { useEffect } from 'react';
import { isDesktopApp } from '../platform/desktop';
import { MOD } from './StatusBar';
import { IconButton } from './ui/Button';
import { Kbd } from './ui/Kbd';

type Shortcut = [keys: string[], label: string];

const GROUPS: Array<{ title: string; shortcuts: Shortcut[] }> = [
  {
    title: 'Partout',
    shortcuts: [
      [[MOD, 'K'], 'Palette de commandes'],
      [['?'], 'Cette aide'],
      [['/'], 'Rechercher'],
      [[MOD, 'Z'], 'Annuler la dernière action'],
      ...(isDesktopApp
        ? ([
            [[MOD, 'O'], 'Ajouter un dossier'],
            [[MOD, 'R'], 'Actualiser les dossiers'],
          ] as Shortcut[])
        : []),
    ],
  },
  {
    title: 'Galerie',
    shortcuts: [
      [[MOD, 'A'], 'Tout sélectionner'],
      [['Échap'], 'Quitter la sélection, ou le lieu ouvert sur la carte'],
      [[MOD, '+'], 'Agrandir les vignettes'],
      [[MOD, '−'], 'Réduire les vignettes'],
      [[MOD, 'clic'], 'Ajouter ou retirer de la sélection'],
      [['Maj', 'clic'], 'Sélectionner une plage'],
      [['glisser'], 'Sélectionner au rectangle (depuis un espace vide)'],
      [['clic droit'], 'Actions sur la photo ou la sélection'],
    ],
  },
  {
    title: 'Visionneuse',
    shortcuts: [
      [['←', '→'], 'Élément précédent ou suivant'],
      [['I'], 'Panneau d’informations'],
      [['F'], 'Ajouter ou retirer des favoris'],
      [['Suppr'], 'Mettre à la corbeille'],
      [['+', '−', '0'], 'Zoomer, dézoomer, vue entière'],
      [['Espace'], 'Mettre le diaporama en pause'],
      [['Échap'], 'Quitter le diaporama, puis la visionneuse'],
    ],
  },
];

/** Aide des raccourcis clavier (touche ?). */
export function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === '?') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[80] flex animate-fade-in items-center justify-center bg-black/35 p-4" onPointerDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="raccourcis-titre"
        onPointerDown={(event) => event.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-[760px] animate-scale-in flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-line px-6 py-4">
          <h2 id="raccourcis-titre" className="flex-1 font-display text-xl font-semibold tracking-tight">
            Raccourcis clavier
          </h2>
          <IconButton label="Fermer (Échap)" onClick={onClose} autoFocus>
            <X />
          </IconButton>
        </div>
        <div className="scrollbar-thin grid gap-x-10 gap-y-6 overflow-y-auto px-6 py-5 md:grid-cols-2">
          {GROUPS.map((group) => (
            <section key={group.title} className={group.title === 'Galerie' ? 'md:row-span-2' : undefined}>
              <h3 className="mb-2 text-sm font-medium text-faint">{group.title}</h3>
              <dl className="flex flex-col">
                {group.shortcuts.map(([keys, label]) => (
                  <div key={label} className="flex items-center gap-4 border-b border-line py-2 last:border-b-0">
                    <dt className="min-w-0 flex-1 text-[15px]">{label}</dt>
                    <dd className="flex shrink-0 gap-1">
                      {keys.map((key) => (
                        <Kbd key={key}>{key}</Kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
