import { X } from 'lucide-react';
import { useMemo } from 'react';
import { duplicateRuleOf, withDuplicateRule, type DuplicateRule, type FolderRules } from '../../lib/folderRules';
import { moveTo } from '../../lib/importQueue';
import { buildFolderTree } from '../../lib/library';
import { isExcluded } from '../../lib/paths';
import { cn } from '../../lib/utils';
import type { MediaItem } from '../../types';
import { Button, IconButton } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { SortableList } from '../ui/SortableList';
import { Switch } from '../ui/Switch';
import { FolderTree } from './FolderTree';

interface DuplicateFoldersDialogProps {
  items: MediaItem[];
  rules: FolderRules;
  onChange: (rules: FolderRules) => void;
  onClose: () => void;
}

const RULE_TONES: Record<DuplicateRule, string> = { normal: 'text-muted', preferred: 'font-medium text-accent', ignored: 'font-medium text-ink' };

/** Dossiers prioritaires et dossiers à laisser de côté pendant la recherche des doublons. */
export function DuplicateFoldersDialog({ items, rules, onChange, onClose }: DuplicateFoldersDialogProps) {
  const tree = useMemo(() => buildFolderTree(items), [items]);
  const { preferred } = rules;
  return (
    <Dialog
      open
      className="max-w-2xl"
      title="Dossiers et doublons"
      description="Prioritaire : c’est la copie de ce dossier qui reste, avec les informations des autres ; les autres vont à la corbeille. Exclu : ses fichiers ne sont pas comparés et ne bougent pas."
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Terminé
        </Button>
      }
    >
      {preferred.length > 0 && (
        <div className="mb-5">
          <h3 className="font-medium">Dossiers prioritaires</h3>
          {preferred.length > 1 && <p className="text-sm text-muted">Une photo présente dans plusieurs d’entre eux reste dans le plus haut de la liste.</p>}
          <SortableList
            label="Dossiers prioritaires"
            items={preferred.map((id) => ({ id }))}
            keyOf={({ id }) => id}
            nameOf={({ id }) => id}
            onMove={(id, index) =>
              onChange({
                ...rules,
                preferred: moveTo(
                  preferred.map((dir) => ({ id: dir })),
                  id,
                  index,
                ).map((entry) => entry.id),
              })
            }
          >
            {({ id }) => (
              <>
                <span className="min-w-0 flex-1 truncate" title={id}>
                  {id}
                </span>
                <IconButton label={`${id} : ne plus être prioritaire`} className="size-8" onClick={() => onChange(withDuplicateRule(rules, id, 'normal'))}>
                  <X />
                </IconButton>
              </>
            )}
          </SortableList>
        </div>
      )}
      <FolderTree tree={tree} marked={[...rules.ignored, ...preferred]}>
        {({ path, name }) => {
          const { rule, inherited } = duplicateRuleOf(path, rules);
          const fromParent = inherited ? (rule === 'ignored' ? 'Exclu avec son dossier' : 'Prioritaire avec son dossier') : 'Normal';
          return (
            <select
              aria-label={`Règle de ${name}`}
              value={inherited ? 'normal' : rule}
              disabled={inherited && rule === 'ignored'}
              onChange={(event) => onChange(withDuplicateRule(rules, path, event.target.value as DuplicateRule))}
              className={cn('h-9 w-48 rounded-lg border border-line bg-surface px-2 text-sm hover:border-line-strong focus:border-accent focus:outline-none disabled:opacity-60', RULE_TONES[rule])}
            >
              <option value="normal">{fromParent}</option>
              <option value="preferred">Prioritaire</option>
              <option value="ignored">Exclu</option>
            </select>
          );
        }}
      </FolderTree>
    </Dialog>
  );
}

interface AnalysisFoldersDialogProps {
  items: MediaItem[];
  unanalysed: readonly string[];
  onChange: (dir: string, analysed: boolean) => void;
  onClose: () => void;
}

/** Dossiers que l'analyse ne doit pas regarder. */
export function AnalysisFoldersDialog({ items, unanalysed, onChange, onClose }: AnalysisFoldersDialogProps) {
  const tree = useMemo(() => buildFolderTree(items), [items]);
  return (
    <Dialog
      open
      className="max-w-2xl"
      title="Dossiers à analyser"
      description="Éteignez un dossier pour que l’analyse ne le regarde pas. Ce qu’elle savait déjà de ses photos est effacé ; les photos restent dans la galerie."
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Terminé
        </Button>
      }
    >
      <FolderTree tree={tree} marked={unanalysed}>
        {({ path, name }) => {
          const off = isExcluded(path, unanalysed);
          const inherited = off && !unanalysed.includes(path);
          return <Switch checked={!off} disabled={inherited} label={off ? `Analyser ${name}` : `Ne pas analyser ${name}`} onChange={(value) => onChange(path, value)} />;
        }}
      </FolderTree>
    </Dialog>
  );
}
