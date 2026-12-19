// b3, what is allowed (spec §11.5): tags, filters and global objects come from
// the contract's lists only. Tags are read from liquidjs' tokenizer, filters
// from the parsed templates, objects from liquidjs' static analysis, so a
// word inside a string or a comment is never mistaken for one.
import { FORM_TYPES, THEME_OBJECTS } from '../../domain/contract.ts';
import type { GateProblem } from '../../domain/gate-types.ts';
import type { GateTheme } from '../../application/gate/types.ts';
import { filtersUsed, isAllowedFilter, isAllowedTag, variablesUsed } from './gate-liquid.ts';
import { renderTarget } from './liquid-scan.ts';
import { problem } from './problem.ts';
import { modelOf, type ThemeModel } from './theme-model.ts';

/** Per snippet, the names every `{% render 'snippet', name: … %}` in the theme gives it. */
export function snippetParameters(model: ThemeModel): Map<string, Set<string>> {
  const byName = new Map<string, Set<string>>();
  for (const file of model.liquidFiles) {
    for (const tag of file.scan.tags) {
      if (tag.name !== 'render') continue;
      const target = renderTarget(tag.args);
      if (target === undefined) continue;
      const names = byName.get(target.snippet) ?? new Set<string>();
      for (const param of target.params) names.add(param);
      byName.set(target.snippet, names);
    }
  }
  return byName;
}

const FORM_TYPE = /^\s*(['"])([^'"]*)\1/u;

export function checkAllowed(theme: GateTheme): GateProblem[] {
  const model = modelOf(theme);
  const parameters = snippetParameters(model);
  const objects: readonly string[] = THEME_OBJECTS;
  const out: GateProblem[] = [];

  for (const file of model.liquidFiles) {
    const reported = new Set<string>();
    const once = (key: string, make: () => GateProblem): void => {
      if (reported.has(key)) return;
      reported.add(key);
      out.push(make());
    };

    for (const tag of file.scan.tags) {
      if (!isAllowedTag(tag.name)) {
        once(`tag:${tag.name}`, () =>
          problem(
            'b3.tag_not_allowed',
            file.path,
            `the tag "${tag.name}" is not allowed.${tag.name === 'include' ? ' Use {% render %} instead.' : ''}`,
            `الوسم "${tag.name}" غير مسموح.${tag.name === 'include' ? ' استعمل {% render %} بدلًا منه.' : ''}`,
            tag.line,
          ),
        );
      }
      if (tag.name === 'form') {
        const type = FORM_TYPE.exec(tag.args)?.[2];
        if (type === undefined || !(FORM_TYPES as readonly string[]).includes(type)) {
          out.push(
            problem(
              'b3.form_type_not_allowed',
              file.path,
              `{% form %} needs one of ${FORM_TYPES.join(', ')} in quotes${type === undefined ? '' : `, not "${type}"`}.`,
              `يحتاج {% form %} إلى أحد الأنواع ${FORM_TYPES.join('، ')} بين علامتي تنصيص${type === undefined ? '' : `، وليس "${type}"`}.`,
              tag.line,
            ),
          );
        }
      }
    }

    if (file.templates === undefined) continue;
    for (const filter of filtersUsed(file.templates)) {
      if (!isAllowedFilter(filter.name)) {
        once(`filter:${filter.name}`, () =>
          problem('b3.filter_not_allowed', file.path, `the filter "${filter.name}" is not allowed.`, `الفلتر "${filter.name}" غير مسموح.`, filter.line),
        );
      }
    }

    const snippet = file.path.startsWith('snippets/') ? file.path.slice('snippets/'.length, -'.liquid'.length) : undefined;
    const given = snippet === undefined ? new Set<string>() : (parameters.get(snippet) ?? new Set<string>());
    for (const use of variablesUsed(model.liquid, file.templates)) {
      const root = use.path[0];
      if (!use.global || root === undefined || objects.includes(root) || given.has(root)) continue;
      once(`object:${root}`, () =>
        problem('b3.object_not_allowed', file.path, `the object "${root}" does not exist in the theme contract.`, `الكائن "${root}" ليس من كائنات عقد الثيم.`, use.line),
      );
    }
  }
  return out;
}
