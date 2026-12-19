// Vitest globalSetup: builds one template database per run (bootstrap plus all
// migrations) and hands its name to the test files. Each file clones it.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { TestProject } from 'vitest/node';
import { adminClient, dropDatabase } from './admin.ts';
import { runMigrations } from '../../src/kernel/db/migrate.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    templateDb: string;
  }
}

const bootstrapPath = fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url));

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const template = `arabfy_tpl_${randomBytes(6).toString('hex')}`;

  const maintenance = await adminClient('postgres');
  try {
    await maintenance.query(`CREATE DATABASE "${template}"`);
  } finally {
    await maintenance.end();
  }

  const inTemplate = await adminClient(template);
  try {
    await inTemplate.query(await readFile(bootstrapPath, 'utf8'));
  } finally {
    await inTemplate.end();
  }

  await runMigrations({ database: template });

  project.provide('templateDb', template);
  return async () => {
    await dropDatabase(template);
  };
}
