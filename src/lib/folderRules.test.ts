import { describe, expect, it } from 'vitest';
import { analysisRank, duplicateRuleOf, NO_RULES, orderedRoots, preferredRank, renameRules, validateRules, withAnalysis, withDuplicateRule } from './folderRules';

describe('règles des dossiers', () => {
  it('relit ce qui est enregistré, même abîmé', () => {
    expect(validateRules(null)).toBeUndefined();
    expect(validateRules({ ignored: ['a', 'a', 'b'], preferred: 'x', autre: 1 })).toEqual({ ...NO_RULES, ignored: ['a', 'b'] });
  });

  it('vaut aussi pour les sous-dossiers, et l’exclusion l’emporte', () => {
    const rules = { ...NO_RULES, ignored: ['Photos/Sauvegarde'], preferred: ['Photos'] };
    expect(duplicateRuleOf('Photos', rules)).toEqual({ rule: 'preferred', inherited: false });
    expect(duplicateRuleOf('Photos/2023', rules)).toEqual({ rule: 'preferred', inherited: true });
    expect(duplicateRuleOf('Photos/Sauvegarde/a', rules)).toEqual({ rule: 'ignored', inherited: true });
    expect(duplicateRuleOf('Photos 2', rules)).toEqual({ rule: 'normal', inherited: false });
  });

  it('n’a qu’une règle par dossier', () => {
    let rules = withDuplicateRule(NO_RULES, 'Classe', 'preferred');
    rules = withDuplicateRule(rules, 'Famille', 'preferred');
    expect(rules.preferred).toEqual(['Classe', 'Famille']);
    rules = withDuplicateRule(rules, 'Classe', 'ignored');
    expect([rules.ignored, rules.preferred]).toEqual([['Classe'], ['Famille']]);
    expect(withDuplicateRule(rules, 'Classe', 'normal').ignored).toEqual([]);
    // Exclure un dossier rend inutile l'exclusion de ses sous-dossiers.
    expect(withDuplicateRule({ ...NO_RULES, ignored: ['A/b', 'C'] }, 'A', 'ignored').ignored).toEqual(['C', 'A']);
    expect(withAnalysis(withAnalysis(NO_RULES, 'A', false), 'A', true)).toEqual(NO_RULES);
  });

  it('classe les fichiers d’après le premier dossier prioritaire', () => {
    expect(['Classe/a.jpg', 'Famille/b.jpg', 'Téléchargements/c.jpg'].map((id) => preferredRank(id, ['Classe', 'Famille']))).toEqual([0, 1, Infinity]);
  });

  it('suit un dossier renommé', () => {
    expect(renameRules({ ...NO_RULES, preferred: ['Classe/2023', 'Autre'] }, 'Classe', 'École/Classe').preferred).toEqual(['École/Classe/2023', 'Autre']);
  });

  it('garde l’ordre d’analyse choisi, puis les nouveaux dossiers', () => {
    const order = orderedRoots(['A', 'B', 'C'], ['C', 'Parti']);
    expect(order).toEqual(['C', 'A', 'B']);
    expect(['C/x', 'B/x', 'Z/x'].map((id) => analysisRank(id, order))).toEqual([0, 2, 3]);
  });
});
