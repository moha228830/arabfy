// What the merchant reads of the AI's work: plain steps in the page's language, never an engine's
// tool id, a command or a path. The events are written by the runner and the engine; this module
// is the one place that decides what of them the page is shown.
import { describe, expect, it } from 'vitest';
import type { JobEventRecord, JobRecord } from '../../src/modules/studio/index.ts';
import { framesOf } from '../../src/modules/compat/application/events-feed.ts';
import { messagesOf } from '../../src/modules/compat/application/job-view.ts';
import { languageOfRequest, safeSpeech, stepFor } from '../../src/modules/compat/domain/step-words.ts';

const LEAKS = /bash|\/work|mcp__|find \.|\bcd\b|grep|glob|\.liquid|\.json/i;

const RAW_TOOLS = [
  'bash', 'mcp__arabfy__read_store', 'mcp__arabfy__generate_images', 'mcp__arabfy__check_theme', 'mcp__arabfy__upsert_products', 'mcp__arabfy__look_at_pages',
  'skill', 'grep', 'glob', 'read', 'write', 'edit', 'multi_edit', 'str_replace_editor', 'something_new_and_odd', 'mcp__other__whatever',
];

function event(seq: number, payload: Record<string, unknown>, kind: JobEventRecord['kind'] = 'step'): JobEventRecord {
  return { seq, kind, payload, createdAt: new Date(1_900_000_000_000 + seq * 1000) };
}

function job(request: string): JobRecord {
  return {
    storeId: 's', id: 'j', accountId: 'a', kind: 'build', state: 'running', request, failureReason: undefined, lastReason: undefined, summary: undefined,
    attempt: 0, repairCount: 0, modelRequests: 0, themeChanged: false, dataChanged: false, baseThemeVersionId: undefined, resultThemeVersionId: undefined,
    leaseOwner: undefined, heartbeatAt: undefined, createdAt: new Date(1_900_000_000_000), stateSince: new Date(1_900_000_000_000), workMs: 0, workStartedAt: undefined,
  };
}

describe('stepFor', () => {
  it('says the four steps the owner named, in Arabic and in English', () => {
    expect(stepFor('mcp__arabfy__read_store', 'ar').text).toBe('يقرأ بيانات متجرك');
    expect(stepFor('mcp__arabfy__generate_images', 'ar').text).toBe('يولّد الصور');
    expect(stepFor('write', 'ar').text).toBe('يعدّل التصميم');
    expect(stepFor('mcp__arabfy__check_theme', 'ar').text).toBe('يفحص التصميم');
    expect(stepFor('mcp__arabfy__read_store', 'en').text).toBe('Reading your store data');
    expect(stepFor('mcp__arabfy__generate_images', 'en').text).toBe('Generating images');
    expect(stepFor('edit', 'en').text).toBe('Editing the design');
    expect(stepFor('mcp__arabfy__check_theme', 'en').text).toBe('Checking the design');
  });

  it('says the look at the page in plain words, and does not take it for an edit of the design', () => {
    expect(stepFor('mcp__arabfy__look_at_pages', 'ar').text).toBe('يراجع شكل الصفحة');
    expect(stepFor('mcp__arabfy__look_at_pages', 'en').text).toBe("Reviewing the page's look");
    expect(stepFor('mcp__arabfy__look_at_pages', 'ar').tool).not.toBe('write');
  });

  it('tells a tool it does not know in general words, never by its identifier', () => {
    expect(stepFor('something_new_and_odd', 'ar').text).toBe('يعمل على متجرك');
    expect(stepFor('something_new_and_odd', 'en').text).toBe('Working on your store');
  });

  it.each(RAW_TOOLS)('shows nothing of %s but a sentence, and sends the page no raw tool id', (raw) => {
    for (const language of ['ar', 'en'] as const) {
      const step = stepFor(raw, language);
      expect(step.text).not.toMatch(LEAKS);
      expect(step.tool).not.toMatch(LEAKS);
    }
  });

  it('keeps the page\'s own «wrote a file» test true for an editing step', () => {
    expect(stepFor('mcp__arabfy__upsert_products', 'ar').tool).not.toBe('write');
    expect(stepFor('multi_edit', 'ar').tool).toBe('write');
  });
});

describe('languageOfRequest', () => {
  it('follows the script the merchant wrote in', () => {
    expect(languageOfRequest('متجر ملابس')).toBe('ar');
    expect(languageOfRequest('a clothing store')).toBe('en');
    expect(languageOfRequest('a store called متجر')).toBe('en');
  });
});

describe('safeSpeech', () => {
  it('drops a line that is a command, a path or a tool id, and keeps the rest of what the AI said', () => {
    expect(safeSpeech('bash - cd /work/theme && find . -type f')).toBeUndefined();
    expect(safeSpeech('mcp__arabfy__read_store')).toBeUndefined();
    expect(safeSpeech('grep - /work/theme')).toBeUndefined();
    expect(safeSpeech('سأبدأ بالهوية.\nglob - /work/theme')).toBe('سأبدأ بالهوية.');
    expect(safeSpeech('أبدأ بالتصميم')).toBe('أبدأ بالتصميم');
  });
});

describe('the transcript the page reads', () => {
  const events: JobEventRecord[] = [
    event(1, { tool: 'bash' }),
    event(2, { text: 'bash - cd /work/theme && find . -type f -name "*.liquid"' }),
    event(3, { tool: 'mcp__arabfy__read_store' }),
    event(4, { text: 'mcp__arabfy__read_store' }),
    event(5, { tool: 'skill' }),
    event(6, { text: 'skill - build-theme' }),
    event(7, { tool: 'write' }),
    event(8, { text: 'write - /work/theme/sections/hero.liquid' }),
    event(9, { file: 'sections/hero.liquid' }),
    event(10, { tool: 'grep' }),
    event(11, { text: 'grep - /work/theme' }),
    event(12, { tool: 'glob' }),
    event(13, { text: 'glob - /work/theme' }),
  ];

  it('holds no command, path or tool id in any field of any row', () => {
    for (const language of ['متجر ملابس', 'a clothing store']) {
      const rows = messagesOf({ job: job(language), events }, undefined);
      for (const row of rows.slice(1)) {
        expect(JSON.stringify(row)).not.toMatch(LEAKS);
      }
    }
  });

  it('holds no command, path or tool id in any frame of the live feed', () => {
    for (const one of events) {
      for (const frame of framesOf(one, 'ar')) expect(JSON.stringify(frame)).not.toMatch(LEAKS);
    }
  });

  it('shows the steps in the language the merchant wrote in', () => {
    const arabic = messagesOf({ job: job('متجر ملابس'), events }, undefined).map((row) => row.text);
    const english = messagesOf({ job: job('a clothing store'), events }, undefined).map((row) => row.text);
    expect(arabic).toContain('يقرأ بيانات متجرك');
    expect(english).toContain('Reading your store data');
  });
});
