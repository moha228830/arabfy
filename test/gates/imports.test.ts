import { describe, expect, it } from 'vitest';
import { scanImports } from '../../tools/gates/lib/imports.ts';

function specs(source: string): string[] {
  return scanImports(source).map((i) => i.specifier);
}

describe('scanImports', () => {
  it('finds static, side-effect, type, and re-export forms', () => {
    const source = [
      "import a from './a.ts';",
      "import { b, c as d } from './b.ts';",
      "import type { E } from './e.ts';",
      "import * as ns from './ns.ts';",
      "import './side.ts';",
      "import def, { x } from './def.ts';",
      "export { y } from './y.ts';",
      "export * from './star.ts';",
      "export * as q from './q.ts';",
      "export type { T } from './t.ts';",
    ].join('\n');
    expect(specs(source)).toEqual([
      './a.ts',
      './b.ts',
      './e.ts',
      './ns.ts',
      './side.ts',
      './def.ts',
      './y.ts',
      './star.ts',
      './q.ts',
      './t.ts',
    ]);
  });

  it('finds multi-line imports and dynamic imports with line numbers', () => {
    const source = "import {\n  a,\n  b,\n} from './multi.ts';\nconst m = await import('./lazy.ts');\n";
    expect(scanImports(source)).toEqual([
      { specifier: './multi.ts', line: 1 },
      { specifier: './lazy.ts', line: 5 },
    ]);
  });

  it('ignores comments, strings, templates, and regex literals', () => {
    const source = [
      "// import x from './comment.ts';",
      "/* import y from './block.ts'; */",
      "const s = \"import z from './string.ts'\";",
      'const t = `import w from "./template.ts"`;',
      "const r = /'/;",
      "const q = 'it\\'s';",
      "export const value = 1;",
      "export function f() { return 1; }",
      "import real from './real.ts';",
    ].join('\n');
    expect(specs(source)).toEqual(['./real.ts']);
  });

  it('ignores import.meta and non-literal dynamic imports', () => {
    expect(specs("const u = import.meta.url; const m = await import(name);")).toEqual([]);
  });
});
