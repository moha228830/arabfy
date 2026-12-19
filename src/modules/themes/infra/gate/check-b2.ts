// b2, reading (spec §11.5): every Liquid file and every JSON file reads
// without an error. What liquidjs says is kept, in its own words.
import type { GateProblem } from '../../domain/gate-types.ts';
import type { GateTheme } from '../../application/gate/types.ts';
import { problem } from './problem.ts';
import { modelOf } from './theme-model.ts';

export function checkReading(theme: GateTheme): GateProblem[] {
  const model = modelOf(theme);
  const out: GateProblem[] = [];
  for (const file of model.liquidFiles) {
    if (file.error !== undefined) {
      out.push(problem('b2.liquid_syntax', file.path, `Liquid cannot read this file: ${file.error.split('\n')[0] ?? file.error}`, `لا يستطيع Liquid قراءة هذا الملف: ${file.error.split('\n')[0] ?? file.error}`));
    }
  }
  for (const [path, file] of model.json) {
    if (!file.ok) out.push(problem('b2.json_invalid', path, `the JSON does not parse: ${file.error}`, `ملف JSON غير صالح: ${file.error}`));
  }
  return out;
}
