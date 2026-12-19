// extractUpload (spec §12.5, BLD-20): one door for a merchant's file. Everything
// that can be decided from the bytes is decided here, before any workshop exists:
// the kind, the size, the zip directory. What needs a parser runs in a workshop with
// no network at all, and its answer is checked here again, because it comes from a
// process that has just read a hostile file.
import { z } from 'zod';
import { claimedKind, sniff } from './sniff.ts';
import type { ClaimedKind } from './sniff.ts';
import { decodeText } from './text-file.ts';
import { REFUSAL_REASONS } from './types.ts';
import type { ExtractDeps, ExtractKind, ExtractLimits, ExtractResult, UploadFile } from './types.ts';
import { inspectZip } from './zip-directory.ts';

const answerSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), text: z.string(), pages: z.number().int().nonnegative(), truncated: z.boolean() }),
  z.object({ ok: z.literal(false), reason: z.enum(REFUSAL_REASONS) }),
]);

const refuse = (reason: Extract<ExtractResult, { ok: false }>['reason']): ExtractResult => ({ ok: false, reason });

function cut(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  // Never cut a surrogate pair in half.
  const end = (text.codePointAt(limit - 1) ?? 0) > 0xffff ? limit - 1 : limit;
  return { text: text.slice(0, end), truncated: true };
}

/** Whether the name's claim fits what the bytes are. A name that claims nothing this reads is never a lie. */
function agrees(claimed: ClaimedKind | undefined, actual: ExtractKind | 'text'): boolean {
  return claimed === undefined || claimed === actual;
}

async function runInWorkshop(kind: ExtractKind, bytes: Uint8Array, deps: ExtractDeps): Promise<ExtractResult> {
  let answer: unknown;
  try {
    answer = await deps.runner.run({ kind, bytes, limits: deps.limits });
  } catch {
    return refuse('failed');
  }
  const parsed = answerSchema.safeParse(answer);
  if (!parsed.success) return refuse('failed');
  if (!parsed.data.ok) return parsed.data;
  const { text, truncated } = cut(parsed.data.text, deps.limits.maxOutputChars);
  return { ok: true, text, pages: parsed.data.pages, truncated: truncated || parsed.data.truncated };
}

function zipKind(names: readonly string[]): ExtractKind | undefined {
  if (names.includes('word/document.xml')) return 'docx';
  if (names.includes('xl/workbook.xml')) return 'xlsx';
  return undefined;
}

function textResult(bytes: Uint8Array, limits: ExtractLimits): ExtractResult {
  const verdict = decodeText(bytes);
  if (!verdict.ok) return refuse(verdict.reason);
  const { text, truncated } = cut(verdict.text, limits.maxOutputChars);
  return { ok: true, text, pages: 1, truncated };
}

async function zipUpload(bytes: Uint8Array, claimed: ClaimedKind | undefined, deps: ExtractDeps): Promise<ExtractResult> {
  const verdict = inspectZip(bytes, deps.limits);
  if (!verdict.ok) return refuse(verdict.reason);
  const kind = zipKind(verdict.names);
  if (kind === undefined) return refuse(claimed === undefined ? 'unsupported_type' : 'type_mismatch');
  return agrees(claimed, kind) ? runInWorkshop(kind, bytes, deps) : refuse('type_mismatch');
}

export async function extractUpload(file: UploadFile, deps: ExtractDeps): Promise<ExtractResult> {
  const { bytes, name } = file;
  if (bytes.byteLength > deps.limits.maxInputBytes) return refuse('too_large');
  const claimed = claimedKind(name);
  const seen = sniff(bytes);
  if (seen === 'pdf') return agrees(claimed, 'pdf') ? runInWorkshop('pdf', bytes, deps) : refuse('type_mismatch');
  if (seen === 'zip') return zipUpload(bytes, claimed, deps);
  if (seen === 'text') return agrees(claimed, 'text') ? textResult(bytes, deps.limits) : refuse('type_mismatch');
  if (seen === 'legacy_office') return refuse('unsupported_type');
  if (claimed === 'text') return refuse('bad_encoding');
  return refuse(claimed === undefined ? 'unsupported_type' : 'type_mismatch');
}
