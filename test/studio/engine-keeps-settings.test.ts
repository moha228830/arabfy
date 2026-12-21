// Spec 11.4.1: the AI builds on top of the merchant's own edits. The rule is in the words the engine is given, so
// these words are pinned: a rewrite of the instructions that drops it fails here, not in a merchant's store.
import { describe, expect, it } from 'vitest';
import { renderThemeFacts } from '../../src/modules/studio/infra/engine/facts.ts';
import { SKILLS } from '../../src/modules/studio/infra/engine/skills.ts';
import { THEME_CONTRACT_VIEW as contract } from '../support/theme-contract.ts';

describe('the engine is told to keep the merchant\'s settings', () => {
  it('in the facts every run gets', () => {
    const facts = renderThemeFacts({ themeRoot: '/work/theme', contract });
    expect(facts).toContain('config/settings_data.json');
    expect(facts).toMatch(/لا تعد ضبطها إلى الافتراضي/u);
    expect(facts).toMatch(/إلا إن طلب التاجر/u);
  });

  it('in the skill that builds', () => {
    const build = SKILLS.find((skill) => skill.name === 'build-theme')?.text ?? '';
    expect(build).toMatch(/لا تغيّر قيمة في `?config\/settings_data\.json/u);
    expect(build).toMatch(/إلا إن طلب التاجر/u);
  });
});
