// Every code the theme editor can refuse with has a sentence in both languages, and no sentence is left for a
// code nothing raises (the same rule the identity and stores modules keep in test/platform/messages-coverage.test.ts).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KERNEL_MESSAGES } from '../../../src/kernel/http/messages.ts';
import { THEME_EDITOR_MESSAGES } from '../../../src/modules/themes/http/theme-editor-messages.ts';

const ROOT = fileURLToPath(new URL('../../../src/modules/themes/', import.meta.url));
const FILES = ['application/theme-editor/service.ts', 'domain/editor/image.ts', 'http/theme-editor-routes.ts'];

function codes(): string[] {
  const found = new Set<string>();
  for (const file of FILES) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    for (const match of text.matchAll(/new AppError\('[a-z_]+', *'([^']+)'/gu)) found.add(match[1] ?? '');
    for (const match of text.matchAll(/'(theme_editor\.image_[a-z_]+)'/gu)) found.add(match[1] ?? '');
    if (file.endsWith('service.ts')) {
      // The refusal of a publish names its reason from the port's answer.
      found.add('theme.nothing_to_publish');
    }
  }
  return [...found].filter((code) => code !== 'request.invalid' && !Object.hasOwn(KERNEL_MESSAGES.en, code)).toSorted();
}

describe('the theme editor refusals', () => {
  it('have a message in Arabic and in English', () => {
    const found = codes();
    expect(found.length).toBeGreaterThan(8);
    for (const code of found) {
      expect(THEME_EDITOR_MESSAGES.ar[code], `ar ${code}`).toBeTruthy();
      expect(THEME_EDITOR_MESSAGES.en[code], `en ${code}`).toBeTruthy();
    }
  });

  it('have no message for a code nothing raises', () => {
    const found = new Set(codes());
    for (const code of Object.keys(THEME_EDITOR_MESSAGES.en)) expect(found.has(code), code).toBe(true);
  });

  it('say the same codes in both languages', () => {
    expect(Object.keys(THEME_EDITOR_MESSAGES.ar).toSorted()).toEqual(Object.keys(THEME_EDITOR_MESSAGES.en).toSorted());
  });
});
