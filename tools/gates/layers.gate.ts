// Spec §5.2 and §5.3: module boundaries, layer directions, no import cycles.
//
// Layout of src/:  kernel/…  modules/<module>/{domain,application,infra,http}/…
//                  modules/<module>/index.ts  main.ts
//
// Rules:
//  - kernel imports nothing from modules or main.ts.
//  - Inside a module, a layer imports only the layers below it:
//      domain → (kernel)        application → domain
//      infra → application, domain      http → application
//    Every layer may use kernel. A module's index.ts may use application and domain.
//  - A file outside a module reaches another module only through
//    modules/<other>/index.ts; a layer never imports its own module's index.ts.
//  - No import cycle anywhere in src/.
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanImports } from './lib/imports.ts';
import { listFiles } from './lib/walk.ts';

const LAYERS = ['domain', 'application', 'infra', 'http'] as const;
type Layer = (typeof LAYERS)[number];

const ALLOWED: Record<Layer, readonly Layer[]> = {
  domain: ['domain'],
  application: ['application', 'domain'],
  infra: ['infra', 'application', 'domain'],
  http: ['http', 'application'],
};

type Place =
  | { kind: 'kernel' }
  | { kind: 'main' }
  | { kind: 'module-index'; module: string }
  | { kind: 'layer'; module: string; layer: Layer }
  | { kind: 'stray'; module: string }
  | { kind: 'other' };

function isLayer(name: string | undefined): name is Layer {
  return LAYERS.some((l) => l === name);
}

/** The files that build modules' infrastructure into one running program (spec 5): main.ts, and the studio's own wiring beside it (the files merchants attach included). */
const COMPOSITION_ROOTS: ReadonlySet<string> = new Set(['main.ts', 'studio-runtime.ts', 'studio-sql.ts', 'studio-contract.ts', 'studio-uploads.ts', 'compose/log.ts', 'compose/observability.ts', 'compose/limits.ts', 'compose/platform.ts', 'compose/storefront.ts', 'compose/studio.ts', 'compose/studio-app.ts', 'compose/studio-doors.ts', 'compose/workshops.ts', 'compose/background.ts', 'compose/media-storage.ts', 'compose/mail.ts', 'compose/operations.ts', 'compose/staff.ts', 'compose/feature.ts', 'compose/intervals.ts', 'compose/legal.ts', 'compose/funnel-hooks.ts', 'compose/fair-use.ts', 'compose/panel-home.ts', 'compose/payments.ts', 'compose/customers.ts', 'compose/tax.ts', 'compose/reports.ts', 'compose/traffic.ts', 'compose/developers.ts', 'compose/rewards.ts', 'compose/engagement.ts', 'compose/messaging.ts', 'compose/apps.ts', 'compose/theme-editor.ts', 'compose/plan-repository.ts', 'compose/promote-cli.ts', 'modules/studio/infra/drop-failed-drafts-cli.ts', 'modules/media/infra/object-store-migrate-cli.ts']);

// `path` is relative to src/ with forward slashes.
function classify(path: string): Place {
  const parts = path.split('/');
  if (parts[0] === 'kernel') return { kind: 'kernel' };
  if (COMPOSITION_ROOTS.has(path)) return { kind: 'main' };
  if (parts[0] !== 'modules') return { kind: 'other' };
  const module = parts[1];
  if (module === undefined || parts.length < 3) return { kind: 'other' };
  if (parts.length === 3 && parts[2] === 'index.ts') return { kind: 'module-index', module };
  const layer = parts[2];
  if (parts.length > 3 && isLayer(layer)) return { kind: 'layer', module, layer };
  return { kind: 'stray', module };
}

function judge(from: Place, to: Place, toPath: string): string | undefined {
  if (from.kind === 'kernel' && (to.kind !== 'kernel' && to.kind !== 'other')) {
    return 'kernel must not import from modules or main.ts';
  }
  if (to.kind === 'main' && from.kind !== 'main') return 'nothing imports main.ts';
  // main.ts is the composition root (spec 5): it builds every module's infra and routes, so it may import any layer.
  if (from.kind === 'main') return undefined;
  if (to.kind === 'layer' || to.kind === 'stray' || to.kind === 'module-index') {
    const sameModule = from.kind !== 'kernel' && from.kind !== 'other' && from.module === to.module;
    if (!sameModule) {
      return to.kind === 'module-index' ? undefined : `reaches inside module ${to.module}; import modules/${to.module}/index.ts instead (${toPath})`;
    }
    if (from.kind === 'layer') {
      if (to.kind === 'module-index') return `layer ${from.layer} must not import its own module's index.ts`;
      if (to.kind === 'stray') return `imports a file outside the layers of module ${to.module}`;
      if (!ALLOWED[from.layer].includes(to.layer)) return `layer ${from.layer} must not import layer ${to.layer}`;
    }
    if (from.kind === 'module-index' && to.kind === 'layer' && to.layer !== 'application' && to.layer !== 'domain') {
      return `index.ts must not import layer ${to.layer}`;
    }
  }
  return undefined;
}

function strayProblem(place: Place, path: string): string | undefined {
  return place.kind === 'stray'
    ? `${path}: files of module ${place.module} must live in index.ts or one of ${LAYERS.join(', ')}`
    : undefined;
}

async function resolveTarget(fromAbs: string, specifier: string, known: Set<string>): Promise<string> {
  const base = resolve(dirname(fromAbs), specifier.replace(/\.js$/u, '.ts'));
  for (const candidate of [base, `${base}.ts`, join(base, 'index.ts')]) {
    if (known.has(candidate)) return candidate;
  }
  return base;
}

function findCycles(graph: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  let counter = 0;
  const visit = (node: string): void => {
    index.set(node, counter);
    low.set(node, counter);
    counter++;
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!graph.has(next)) continue;
      if (!index.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) ?? 0, index.get(next) ?? 0));
      }
    }
    if (low.get(node) === index.get(node)) {
      const members: string[] = [];
      for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
        onStack.delete(top);
        members.push(top);
        if (top === node) break;
      }
      const selfLoop = members.length === 1 && (graph.get(node) ?? []).includes(node);
      if (members.length > 1 || selfLoop) cycles.push(members.toSorted());
    }
  };
  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  return cycles;
}

export async function check(rootDir: string): Promise<string[]> {
  const srcDir = join(rootDir, 'src');
  const files = await listFiles(srcDir, ['.ts']);
  const known = new Set(files);
  const rel = (abs: string): string => relative(srcDir, abs).split(sep).join('/');
  const problems: string[] = [];
  const graph = new Map<string, string[]>();

  for (const file of files) {
    const path = rel(file);
    const from = classify(path);
    const stray = strayProblem(from, `src/${path}`);
    if (stray !== undefined) problems.push(stray);
    const edges: string[] = [];
    graph.set(file, edges);
    const source = await readFile(file, 'utf8');
    for (const { specifier, line } of scanImports(source)) {
      if (!specifier.startsWith('.')) continue;
      const target = await resolveTarget(file, specifier, known);
      const toPath = rel(target);
      if (toPath.startsWith('..')) continue;
      edges.push(target);
      const reason = judge(from, classify(toPath), toPath);
      if (reason !== undefined) problems.push(`src/${path}:${line} imports ${specifier}: ${reason}`);
    }
  }

  for (const cycle of findCycles(graph)) {
    problems.push(`import cycle among: ${cycle.map((f) => `src/${rel(f)}`).join(', ')}`);
  }
  return problems;
}

export async function run(): Promise<string[]> {
  return check(fileURLToPath(new URL('../..', import.meta.url)));
}
