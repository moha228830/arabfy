// Builds and publishes the E2B templates (spec §5.4). It costs money and needs the owner's account, so
// nothing runs it but the owner (docs/ops/e2b.md):
//
//   E2B_API_KEY=... node e2b/build.ts workshop     the build workshop  -> E2B_WORKSHOP_TEMPLATE
//   E2B_API_KEY=... node e2b/build.ts extract      the extraction one  -> E2B_EXTRACT_TEMPLATE
//   E2B_API_KEY=... node e2b/build.ts all
//
// Run it again whenever docker/workshop or docker/extract changes (a new engine release, a new extractor).
// The files of those folders are copied next to the template for the build (the SDK reads from there and
// refuses absolute paths) and removed after, so the Dockerfiles stay the one source of the contents.
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultBuildLogger, Template } from 'e2b';
import { EXTRACT_CONTEXT, EXTRACT_FILES, EXTRACT_TEMPLATE_NAME, extractTemplate } from './extract/template.ts';
import { pinOf, WORKSHOP_CONTEXT, WORKSHOP_FILES, WORKSHOP_TEMPLATE_NAME, workshopTemplate } from './workshop/template.ts';

const here = dirname(fileURLToPath(import.meta.url));
const docker = join(here, '..', 'docker');

/** The sandbox size is the template's. A Next-free theme build and the engine fit in 2 CPU and 2 GB; overridable without a code change. */
const CPU_COUNT = Number(process.env['ARABFY_TEMPLATE_CPU'] ?? 2);
const MEMORY_MB = Number(process.env['ARABFY_TEMPLATE_MEMORY_MB'] ?? 2048);

const say = (line: string): void => { process.stdout.write(`${line}\n`); };
const complain = (line: string): void => { process.stderr.write(`${line}\n`); };

async function stage(from: string, to: string, files: readonly string[]): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const name of files) await copyFile(join(from, name), join(to, name));
}

async function build(which: 'workshop' | 'extract', apiKey: string): Promise<void> {
  const folder = which === 'workshop' ? 'workshop' : 'extract';
  const context = join(here, folder, which === 'workshop' ? WORKSHOP_CONTEXT : EXTRACT_CONTEXT);
  try {
    await stage(join(docker, folder), context, which === 'workshop' ? WORKSHOP_FILES : EXTRACT_FILES);
    const template = which === 'workshop' ? workshopTemplate(pinOf(await readFile(join(docker, 'workshop', 'Dockerfile'), 'utf8'))) : extractTemplate();
    const name = which === 'workshop' ? WORKSHOP_TEMPLATE_NAME : EXTRACT_TEMPLATE_NAME;
    const info = await Template.build(template, name, { cpuCount: CPU_COUNT, memoryMB: MEMORY_MB, onBuildLogs: defaultBuildLogger(), apiKey });
    const variable = which === 'workshop' ? 'E2B_WORKSHOP_TEMPLATE' : 'E2B_EXTRACT_TEMPLATE';
    say(`\nready: ${info.name} (templateId ${info.templateId})`);
    say(`set ${variable}=${info.name}  (the name; the id works as well)`);
  } finally {
    await rm(context, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const apiKey = process.env['E2B_API_KEY'];
  if (apiKey === undefined || apiKey === '') {
    complain('E2B_API_KEY is not set.');
    process.exitCode = 2;
    return;
  }
  const which = process.argv[2];
  if (which !== 'workshop' && which !== 'extract' && which !== 'all') {
    complain('usage: node e2b/build.ts workshop | extract | all');
    process.exitCode = 2;
    return;
  }
  try {
    if (which === 'workshop' || which === 'all') await build('workshop', apiKey);
    if (which === 'extract' || which === 'all') await build('extract', apiKey);
  } catch (error) {
    complain(`the template build failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'}`);
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
