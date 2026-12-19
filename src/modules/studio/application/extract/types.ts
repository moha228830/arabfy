// Safe extraction of merchant uploads (spec §12.5): the shapes the rest of the
// studio sees. A merchant's file is hostile input, so every limit is config, and
// what comes back is text: data for the model to read, never anything to run.

export type ExtractKind = 'pdf' | 'docx' | 'xlsx';

export interface ExtractLimits {
  /** The upload itself, in bytes. */
  readonly maxInputBytes: number;
  /** Entries in a zip-based Office file. */
  readonly maxEntries: number;
  /** All entries together, as the zip directory declares them and again as they inflate. */
  readonly maxTotalUncompressedBytes: number;
  readonly maxEntryUncompressedBytes: number;
  /** Inflated size over stored size, per entry. Applies to entries above `ratioFloorBytes`. */
  readonly maxEntryRatio: number;
  /** Below this an entry is too small to hurt, so a high ratio on it is only a well-compressed XML part. */
  readonly ratioFloorBytes: number;
  /** PDF pages read; the rest are dropped and the result says truncated. */
  readonly maxPages: number;
  /** Characters returned; the rest are dropped and the result says truncated. */
  readonly maxOutputChars: number;
  /** The whole extraction in the workshop, copy in to result out. Over it the workshop is killed. */
  readonly wallTimeMs: number;
}

const MIB = 1024 * 1024;

/** Chosen from nobel's own ceilings (20 MiB a part, 60 MiB in all, 400k characters), tightened on time. */
export const DEFAULT_EXTRACT_LIMITS: ExtractLimits = {
  maxInputBytes: 25 * MIB,
  maxEntries: 1000,
  maxTotalUncompressedBytes: 64 * MIB,
  maxEntryUncompressedBytes: 20 * MIB,
  maxEntryRatio: 100,
  ratioFloorBytes: 256 * 1024,
  maxPages: 60,
  maxOutputChars: 400_000,
  wallTimeMs: 30_000,
};

export const REFUSAL_REASONS = [
  'too_large',
  'unsupported_type',
  'type_mismatch',
  'zip_bomb',
  'timeout',
  'unreadable',
  'bad_encoding',
  'failed',
] as const;

export type ExtractRefusal = (typeof REFUSAL_REASONS)[number];

export interface UploadFile {
  /** The merchant's file name. It is only compared with what the bytes are, never trusted for the kind. */
  readonly name: string;
  readonly bytes: Uint8Array;
}

export type ExtractResult =
  | { readonly ok: true; readonly text: string; readonly pages: number; readonly truncated: boolean }
  | { readonly ok: false; readonly reason: ExtractRefusal };

export interface RunnerRequest {
  readonly kind: ExtractKind;
  readonly bytes: Uint8Array;
  readonly limits: ExtractLimits;
}

/**
 * Runs one extraction in an isolated place with no network. Its answer is untrusted
 * (it comes from a process that has just read a hostile file), so it is typed
 * `unknown` and `extractUpload` parses it.
 */
export interface ExtractRunner {
  run(request: RunnerRequest): Promise<unknown>;
}

export interface ExtractDeps {
  readonly limits: ExtractLimits;
  readonly runner: ExtractRunner;
}
