// The theme-building skills, as files at dsh's skill root (`.agents/skills/
// <name>/SKILL.md` under the theme root). Replaces nobel's skills.ts at
// 540d4b99 (the superpowers method and the Next.js design skills); the
// mechanism is the same, the content is Arabfy's: build, edit and repair.
// Short on purpose: each is read whole at the start of a run.
import type { EngineRunInput } from '../../domain/engine.ts';
import type { Workshop } from '../../domain/workshop.ts';
import { DSH_SKILLS_DIR } from './pin.ts';
import { SKILL as BUILD_THEME } from './skills/build-theme.ts';
import { SKILL as EDIT_THEME } from './skills/edit-theme.ts';
import { SKILL as REPAIR_THEME } from './skills/repair-theme.ts';

export interface Skill {
  /** The directory name, which dsh also reads from the frontmatter's `name`. */
  readonly name: string;
  readonly text: string;
}

export const SKILLS: readonly Skill[] = [
  { name: 'build-theme', text: BUILD_THEME },
  { name: 'edit-theme', text: EDIT_THEME },
  { name: 'repair-theme', text: REPAIR_THEME },
];

const SKILL_FOR_MODE: Readonly<Record<EngineRunInput['mode'], string>> = {
  build: 'build-theme',
  import: 'build-theme',
  edit: 'edit-theme',
  repair: 'repair-theme',
  // The review sends a build or an edit back to look at its own work: the part of those skills that says how.
  review: 'edit-theme',
};

export function skillForMode(mode: EngineRunInput['mode']): string {
  return SKILL_FOR_MODE[mode];
}

/** Writes the skills before the run, so dsh's discovery finds them at the session's start. */
export async function installSkills(workshop: Workshop, themeRoot: string): Promise<void> {
  for (const skill of SKILLS) await workshop.writeFile(`${themeRoot}/${DSH_SKILLS_DIR}/${skill.name}/SKILL.md`, skill.text);
}
