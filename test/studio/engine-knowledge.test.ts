// What the engine tells the model: the theme-contract facts, the three skills
// and the run's prompt. The facts are generated from the contract file the gate
// itself reads, so a rule cannot be taught that the gate does not enforce, and a
// tag added to the contract reaches the model without a second edit.
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_FILTERS,
  ALLOWED_TAGS,
  FORM_TYPES,
  LIMITS,
  REQUIRED_FILES,
  REQUIRED_TEMPLATES,
  SETTING_TYPES,
  THEME_FOLDERS,
  THEME_OBJECTS,
} from '../../src/modules/themes/domain/contract.ts';
import { renderThemeFacts } from '../../src/modules/studio/infra/engine/facts.ts';
import { readFile } from 'node:fs/promises';
import { composePrompt } from '../../src/modules/studio/infra/engine/prompt.ts';
import { EMPTY_STORE_RULE, LOOK_AND_REVIEW, SUMMARY_RULE } from '../../src/modules/studio/infra/engine/skills/shared.ts';
import { installSkills, SKILLS, skillForMode } from '../../src/modules/studio/infra/engine/skills.ts';
import { DSH_SKILLS_DIR } from '../../src/modules/studio/infra/engine/pin.ts';
import { engineInput, TEST_DOORS, THEME_ROOT } from '../support/engine-input.ts';
import { THEME_CONTRACT_VIEW } from '../support/theme-contract.ts';
import { ScriptedWorkshop } from '../support/workshop-double.ts';

describe('renderThemeFacts', () => {
  const facts = renderThemeFacts({ themeRoot: THEME_ROOT, contract: THEME_CONTRACT_VIEW });

  it('lists every folder with its extensions, every required file and template', () => {
    for (const [folder, extensions] of Object.entries(THEME_FOLDERS)) {
      expect(facts).toContain(`${folder}/`);
      for (const extension of extensions) expect(facts).toContain(extension);
    }
    for (const file of REQUIRED_FILES) expect(facts).toContain(file);
    for (const template of REQUIRED_TEMPLATES) expect(facts).toContain(`templates/${template}.json`);
  });

  it('lists every allowed tag, filter, object, setting type and form type', () => {
    for (const name of [...ALLOWED_TAGS, ...ALLOWED_FILTERS, ...THEME_OBJECTS, ...SETTING_TYPES, ...FORM_TYPES]) {
      expect(facts, name).toContain(`\`${name}\``);
    }
  });

  it('states the hard limits the gate enforces', () => {
    expect(facts).toContain(String(LIMITS.fileCount));
    expect(facts).toContain(`${String(LIMITS.textFileBytes / 1024)} KB`);
    expect(facts).toContain(`${String(LIMITS.themeBytes / 1024 / 1024)} MB`);
  });

  it('forbids what the gate refuses: include, inline scripts, external links, svg', () => {
    expect(facts).toMatch(/`include`/);
    expect(facts).toMatch(/<script>/);
    expect(facts).toMatch(/SVG/);
    expect(facts).toMatch(/http/);
  });

  it('teaches the rules a theme gets wrong: money in minor units, render by constant name, right-to-left', () => {
    expect(facts).toMatch(/money/);
    expect(facts).toMatch(/render/);
    expect(facts).toMatch(/RTL/);
    expect(facts).toMatch(/margin-inline/);
  });

  it('names the tools by the names the model sees, and the theme root', () => {
    for (const tool of ['check_theme', 'generate_images', 'read_store', 'look_at_pages']) expect(facts).toContain(`mcp__arabfy__${tool}`);
    expect(facts).toContain(THEME_ROOT);
  });

  it('carries nothing of the other engine\'s product', () => {
    expect(facts).not.toMatch(/Next\.js|npm run|\.env|preview port|nobel/i);
  });

  it('stays small enough to ride in every session as a baseline message', () => {
    expect(facts.length).toBeLessThan(9_000);
  });
});

describe('skills', () => {
  it('are the three the spec asks for: build, edit, repair', () => {
    expect(SKILLS.map((skill) => skill.name)).toEqual(['build-theme', 'edit-theme', 'repair-theme']);
  });

  it.each(SKILLS.map((skill) => [skill.name, skill.text] as const))('%s is well-formed and short', (name, text) => {
    expect(text.startsWith(`---\nname: ${name}\ndescription: `)).toBe(true);
    expect(text.split('\n---\n')).toHaveLength(2);
    expect(text.length).toBeLessThan(8_000);
    expect(text).toContain('check_theme');
  });

  it('teach Arabic and right-to-left in the one that builds', () => {
    const build = SKILLS.find((skill) => skill.name === 'build-theme')?.text ?? '';
    expect(build).toMatch(/RTL/);
    expect(build).toMatch(/dir="rtl"|dir=/);
    expect(build).toMatch(/margin-inline|padding-inline/);
    expect(build).toMatch(/locales\/ar\.json/);
  });

  it('send repair runs to the gate\'s problems and not to a rewrite', () => {
    const repair = SKILLS.find((skill) => skill.name === 'repair-theme')?.text ?? '';
    expect(repair).toMatch(/b\d+\./);
    expect(repair).toMatch(/لا تعد كتابة|الحد الأدنى|minimal/i);
  });

  it('EDT-15: tell the engine to write the words of a text setting as {ar, en}', () => {
    for (const name of ['build-theme', 'edit-theme', 'repair-theme']) {
      const text = SKILLS.find((skill) => skill.name === name)?.text ?? '';
      expect(text, name).toMatch(/\{ "ar": "\.\.\.", "en": "\.\.\." \}/u);
      expect(text, name).toMatch(/default/u);
    }
    for (const name of ['build-theme', 'edit-theme']) {
      expect(SKILLS.find((skill) => skill.name === name)?.text, name).toMatch(/textarea/u);
    }
  });

  it('are written where dsh discovers them, under the theme root', async () => {
    const workshop = new ScriptedWorkshop();
    await installSkills(workshop, THEME_ROOT);
    for (const skill of SKILLS) expect(workshop.text(`${THEME_ROOT}/${DSH_SKILLS_DIR}/${skill.name}/SKILL.md`)).toBe(skill.text);
  });

  it('route each job mode to one skill', () => {
    expect(skillForMode('build')).toBe('build-theme');
    expect(skillForMode('edit')).toBe('edit-theme');
    expect(skillForMode('repair')).toBe('repair-theme');
    expect(skillForMode('import')).toBe('build-theme');
    expect(skillForMode('review')).toBe('edit-theme');
  });
});

const text = (name: string): string => SKILLS.find((skill) => skill.name === name)?.text ?? '';

describe('DSN-10: what the skills teach about looking, empty stores and the closing words', () => {
  it('the build and the edit skill both carry the rule for a store with no products, and the rule is written once', async () => {
    for (const name of ['build-theme', 'edit-theme']) {
      expect(text(name), name).toContain(EMPTY_STORE_RULE);
      expect(text(name), name).toMatch(/totalProducts/u);
      expect(text(name), name).toMatch(/5 إلى 8/u);
      expect(text(name), name).toContain('product_images');
      expect(text(name), name).toContain('upsert_collections');
    }
    // Neither skill's own file repeats it: the one source is shared.ts.
    for (const file of ['build-theme', 'edit-theme']) {
      const source = await readFile(new URL(`../../src/modules/studio/infra/engine/skills/${file}.ts`, import.meta.url), 'utf8');
      expect(source, file).not.toContain('upsert_products');
    }
    expect(text('repair-theme')).not.toContain('totalProducts');
  });

  it('the build and the edit skill tell the model to look at its pages, review them on the ten questions, fix, and look again', () => {
    for (const name of ['build-theme', 'edit-theme']) {
      expect(text(name), name).toContain(LOOK_AND_REVIEW);
      expect(text(name), name).toContain('look_at_pages');
      for (let n = 1; n <= 10; n += 1) expect(text(name), `${name} ${String(n)}`).toContain(`\n${String(n)}. `);
      expect(text(name), name).toMatch(/نظرة، فإصلاح، فنظرة أخيرة/u);
    }
  });

  it('the build skill orders the work: read the store, brief, compose from the library, tokens, images, look, check', () => {
    const build = text('build-theme');
    // `check_theme` is also named in the front matter; its place in the work is the last one.
    const at = (needle: string): number => (needle === 'check_theme' ? build.lastIndexOf(needle) : build.indexOf(needle));
    const order = ['read_store', 'مذكرة التصميم', 'ركّب من مكتبته أولًا', 'الرموز لا القيم', 'generate_images', 'look_at_pages', 'check_theme'].map(at);
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    // The library is named generically: the folder is listed, not hard-coded.
    expect(build).toMatch(/اسرد `sections\//u);
    expect(build).toMatch(/presets\//u);
    expect(build).toMatch(/font_\*/u);
  });

  it('does not tell the model to ignore missing product pictures: a look shows the store\'s own media', () => {
    for (const name of ['build-theme', 'edit-theme']) expect(text(name), name).not.toMatch(/لا تظهر في صور النظرة|فلا تحكم بغيابها/u);
  });

  it('the closing words describe store data only from what read_store returned, and never say "passed" for anything but the gate', () => {
    for (const name of ['build-theme', 'edit-theme']) {
      expect(text(name), name).toContain(SUMMARY_RULE);
      expect(text(name), name).toMatch(/إلا بما أعاده `read_store`/u);
      expect(text(name), name).toMatch(/البوابة وحدها تقولها/u);
    }
    expect(text('repair-theme')).toMatch(/البوابة وحدها تقولها/u);
  });

  it('the build skill gives the concrete design rules: no empty section, the real name, a varied rhythm, one call to action, the phone checked', () => {
    const build = text('build-theme');
    for (const rule of [/لا قسم فارغ/u, /اسم المتجر الحقيقي/u, /إيقاع متنوع/u, /دعوة واحدة/u, /الجوال أولًا/u]) expect(build).toMatch(rule);
  });
});

describe('composePrompt', () => {
  it('names the skill for the mode, then the merchant\'s words verbatim', () => {
    const { input } = engineInput(new ScriptedWorkshop(), { instructions: 'كبّر الصور في الصفحة الرئيسية', mode: 'edit' });
    const prompt = composePrompt(input);
    expect(prompt).toContain('edit-theme');
    expect(prompt).toContain('كبّر الصور في الصفحة الرئيسية');
  });

  it('carries the context pack: store facts, recent jobs, and the answers already given', () => {
    const { input } = engineInput(new ScriptedWorkshop(), {
      context: {
        storeFacts: 'اسم المتجر: عطر الشرق',
        recentJobs: [{ kind: 'build', request: 'ابنِ متجر عطور', summary: 'بُني الثيم الأول بألوان ذهبية' }],
        answers: [{ question: 'أي لون تفضّل؟', answer: 'ذهبي' }],
      },
    });
    const prompt = composePrompt(input);
    expect(prompt).toContain('اسم المتجر: عطر الشرق');
    expect(prompt).toContain('بُني الثيم الأول بألوان ذهبية');
    expect(prompt).toContain('أي لون تفضّل؟');
    expect(prompt).toContain('ذهبي');
  });

  it('on a review run names the edit skill and labels the instruction as the platform\'s, not the merchant\'s', () => {
    const { input } = engineInput(new ScriptedWorkshop(), { mode: 'review', instructions: 'شغّل look_at_pages' });
    const prompt = composePrompt(input);
    expect(prompt).toContain('edit-theme');
    expect(prompt).toContain('## طلب المراجعة قبل التسليم\nشغّل look_at_pages');
    expect(prompt).not.toContain('## طلب التاجر');
  });

  it('on a repair run puts the gate\'s problems first-class', () => {
    const { input } = engineInput(new ScriptedWorkshop(), { mode: 'repair', instructions: 'b3.tag_not_allowed [sections/hero.liquid]: include is not allowed' });
    const prompt = composePrompt(input);
    expect(prompt).toContain('repair-theme');
    expect(prompt).toContain('b3.tag_not_allowed');
  });

  it('never carries a token', () => {
    expect(composePrompt(engineInput(new ScriptedWorkshop()).input)).not.toContain(TEST_DOORS.token);
  });

  it('leaves out empty sections rather than printing empty headings', () => {
    const prompt = composePrompt(engineInput(new ScriptedWorkshop()).input);
    expect(prompt).not.toContain('الأسئلة التي أُجيب عنها');
    expect(prompt).not.toContain('آخر المهام');
  });
});
