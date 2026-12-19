// The extraction runner (spec §12.5): copy the file into a fresh no-network
// workshop, run the extractor under a wall-time limit, read the result with a
// byte limit, and remove the workshop, whatever happened.
import type { ExtractLimits, ExtractRunner, RunnerRequest } from '../../application/extract/index.ts';
import type { ExtractWorkshop } from './workshop.ts';

export const EXTRACT_SCRIPT = '/opt/arabfy-extract/extract.py';
const INPUT = '/work/input.bin';
const RESULT = '/work/result.json';

/** What the in-workshop program is told: only the limits it enforces itself. */
function scriptLimits(limits: ExtractLimits): string {
  return JSON.stringify({
    maxEntries: limits.maxEntries,
    maxTotalUncompressedBytes: limits.maxTotalUncompressedBytes,
    maxEntryUncompressedBytes: limits.maxEntryUncompressedBytes,
    maxEntryRatio: limits.maxEntryRatio,
    ratioFloorBytes: limits.ratioFloorBytes,
    maxPages: limits.maxPages,
    maxOutputChars: limits.maxOutputChars,
    // It stops itself a little before the hard kill, so a slow file is a clean refusal when it can be.
    deadlineMs: Math.max(500, limits.wallTimeMs - 2000),
  });
}

/** Room for the JSON around the text: four bytes per character is the most UTF-8 spends, doubled for escapes. */
const resultBytes = (limits: ExtractLimits): number => limits.maxOutputChars * 8 + 64 * 1024;

export function createWorkshopExtractRunner(create: () => Promise<ExtractWorkshop>): ExtractRunner {
  return {
    async run(request: RunnerRequest): Promise<unknown> {
      const { kind, bytes, limits } = request;
      const workshop = await create();
      try {
        await workshop.writeFile(INPUT, bytes);
        const done = await workshop.exec(['python3', '-I', EXTRACT_SCRIPT, kind, INPUT, RESULT, scriptLimits(limits)], { timeoutMs: limits.wallTimeMs });
        // The wall-time kill leaves no exit code: the program did not finish.
        if (done.exitCode === undefined) return { ok: false, reason: 'timeout' };
        let raw: Uint8Array;
        try {
          raw = await workshop.readFile(RESULT, resultBytes(limits));
        } catch {
          // No result: the program died (the memory wall, a crash) before it could write one.
          return { ok: false, reason: 'failed' };
        }
        const answer: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
        return answer;
      } finally {
        await workshop.kill().catch(() => undefined);
      }
    },
  };
}
