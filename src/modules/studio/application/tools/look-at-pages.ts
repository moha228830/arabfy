// look_at_pages (spec 11.8, 12.5, DSN-8): the model's eyes. The workshop's files go to the server, which draws the
// store's home page and one product page on the store's real data (the job's own drafts included) in the gate's own
// browser, and returns small screenshots. It saves no theme version and changes nothing.
//   - Three looks a job. The count and the cap check are made under the job's lock, so two calls at once cannot both
//     take the last look.
//   - A look is a row in the usage ledger (an `image` row marked `look`, settled at zero: the platform's browser costs
//     no provider money; the model's reading of the pictures is billed by the relay). Its cap check is the same as an
//     image's, so a job over its cap gets no look. The theme's fingerprint rides in the row (`provider_id`), which is how
//     the runner knows a look came after the last change.
//   - A theme that does not draw comes back as words the model can fix with, and costs no look.
import { AppError } from '../../../../kernel/errors.ts';
import { MAX_LOOKS_PER_JOB, type LookAtPagesRequest, type LookAtPagesResponse } from '../../domain/tools.ts';
import type { CapHit, JobTokenClaims } from '../../domain/usage.ts';
import type { ImageUsage } from '../usage/index.ts';
import type { KeyedMutex } from './keyed-mutex.ts';
import type { LookLedger, PageLooker, ToolsConfig } from './ports.ts';
import { themeFingerprint } from './theme-fingerprint.ts';
import { toGateInput } from './theme-input.ts';

/** The `model` column of a look's ledger row: what tells it from a picture the model asked for. */
export const LOOK_USAGE_MODEL = 'look';
/** What `provider_id` starts with on a look's row, followed by the theme's fingerprint. */
export const LOOK_PROVIDER_PREFIX = 'look:';

const DEFAULT_LOOK_TIMEOUT_MS = 60_000;
const MAX_PROBLEMS_SHOWN = 5;

export interface LookAtPagesDeps {
  readonly looker: PageLooker;
  readonly images: Pick<ImageUsage, 'reserve' | 'settle' | 'fail'>;
  readonly looks: LookLedger;
  readonly config: ToolsConfig;
  readonly mutex: KeyedMutex;
}

const refuse = (message: string, looksLeft: number): LookAtPagesResponse => ({ ok: false, message, looksLeft });

function capText(cap: CapHit): string {
  if (cap === 'job') return 'This job has reached its cost limit, so no more looks can be taken. Finish with what you have and run check_theme.';
  if (cap === 'account') return "The store's balance for this month is used up, so no more looks can be taken.";
  return 'Looking at pages is paused for the moment. Finish with what you have and run check_theme.';
}

export function createLookAtPages(deps: LookAtPagesDeps): (claims: JobTokenClaims, request: LookAtPagesRequest) => Promise<LookAtPagesResponse> {
  return async (claims, request) => {
    return deps.mutex.run(`look:${claims.jobId}`, async (): Promise<LookAtPagesResponse> => {
      const { count } = await deps.looks.state(claims.storeId, claims.jobId);
      const left = Math.max(0, MAX_LOOKS_PER_JOB - count);
      if (left === 0) {
        return refuse(`This job has used its ${String(MAX_LOOKS_PER_JOB)} looks. Review what you already saw, fix what is still wrong and run check_theme.`, 0);
      }
      const theme = toGateInput(request.files);
      if (!theme.ok) {
        const shown = theme.problems.slice(0, MAX_PROBLEMS_SHOWN).map((one) => `- ${one.file === undefined ? '' : `[${one.file}] `}${one.message}`);
        return refuse(`The theme could not be read, so it was not drawn (this costs no look):\n${shown.join('\n')}`, left);
      }
      const reservation = await deps.images.reserve(claims, 0n, LOOK_USAGE_MODEL);
      if (!reservation.ok) return refuse(capText(reservation.cap), left);
      const { entry } = reservation;

      let outcome: Awaited<ReturnType<PageLooker['look']>>;
      try {
        outcome = await deps.looker.look({
          storeId: claims.storeId,
          files: theme.input.files,
          binaryContents: theme.input.binaryContents,
          signal: AbortSignal.timeout(deps.config.lookTimeoutMs ?? DEFAULT_LOOK_TIMEOUT_MS),
        });
      } catch (error) {
        await deps.images.fail(entry).catch(() => false);
        throw error;
      }
      if (outcome.kind === 'unavailable') {
        // Marked as such: the runner reads it, so a job whose eyes do not work is not sent back to use them.
        await deps.images.fail(entry, 'unavailable').catch(() => false);
        throw new AppError('unavailable', 'look.unavailable');
      }
      if (outcome.kind === 'render_error') {
        await deps.images.fail(entry).catch(() => false);
        return refuse(`The pages could not be drawn, so there is nothing to look at yet (this costs no look). Fix this first:\n${outcome.message}`, left);
      }
      await deps.images.settle(entry, 0n, `${LOOK_PROVIDER_PREFIX}${themeFingerprint({ files: theme.input.files, binaryContents: theme.input.binaryContents })}`);
      return {
        ok: true,
        shots: outcome.shots.map((shot) => ({ label: shot.label, contentType: 'image/jpeg', dataBase64: Buffer.from(shot.bytes).toString('base64') })),
        looksLeft: left - 1,
      };
    });
  };
}
