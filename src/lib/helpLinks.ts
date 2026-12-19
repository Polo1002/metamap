/**
 * Où demander de l'aide et suivre MetaMap. Les mêmes adresses figurent dans le menu Aide de
 * l'application Mac (src-tauri/src/menu.rs) et dans ses droits d'ouverture
 * (src-tauri/capabilities/default.json) ; helpLinks.test.ts vérifie qu'elles restent identiques.
 */
export interface HelpLink {
  label: string;
  hint: string;
  url: string;
}

export const HELP_LINKS: readonly HelpLink[] = [
  {
    label: 'Poser une question',
    hint: 'Installation, utilisation : dans les Discussions GitHub.',
    url: 'https://github.com/Polo1002/metamap/discussions/categories/questions-et-aide',
  },
  {
    label: 'Signaler un problème',
    hint: 'Plantage, photo mal lue, résultat faux : un formulaire sur GitHub.',
    url: 'https://github.com/Polo1002/metamap/issues/new?template=probleme.yml',
  },
  {
    label: 'Serveur Discord',
    hint: 'Les nouvelles versions et l’entraide entre utilisateurs.',
    url: 'https://discord.gg/DbfNd65EPA',
  },
];
