// The e-invoicing use cases (spec 18.9): the merchant's onboarding and views, and the two background passes (signing and sending).
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { UnitDetails } from '../domain/unit.ts';
import { asActor, contextOf, type EinvoiceDeps } from './context.ts';
import { activate, readUnit, renew, requestCsid, runChecks, saveDetails } from './onboarding.ts';
import type { Attention, StatusView, SubmissionView } from './ports.ts';
import { reportDue } from './reporting.ts';
import { signDue } from './signing.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const CURSOR = /^[0-9]{1,18}$/u;
const MAX_PAGE = 100;

export interface SubmissionsPage {
  readonly items: readonly SubmissionView[];
  readonly nextCursor: string | null;
}

export function createEinvoiceService(deps: EinvoiceDeps) {
  const ctx = contextOf(deps);
  return {
    unit: (actor: Actor | undefined) => readUnit(ctx, actor),
    saveDetails: (actor: Actor | undefined, input: UnitDetails) => saveDetails(ctx, actor, input),
    requestCsid: (actor: Actor | undefined, otp: string) => requestCsid(ctx, actor, otp),
    runChecks: (actor: Actor | undefined) => runChecks(ctx, actor),
    activate: (actor: Actor | undefined) => activate(ctx, actor),
    renew: (actor: Actor | undefined, otp: string) => renew(ctx, actor, otp),

    /** The store-wide view: what needs the merchant (rejected, or still not sent a day after its issue), or everything. */
    submissions(actor: Actor | undefined, input: { readonly filter?: Attention | undefined; readonly limit?: number | undefined; readonly cursor?: string | undefined }): Promise<SubmissionsPage> {
      return asActor(ctx, actor, 'read_orders', async (tx) => {
        const limit = Math.min(input.limit ?? 50, MAX_PAGE);
        if (!Number.isInteger(limit) || limit < 1) throw new AppError('invalid', 'einvoice.limit_invalid');
        if (input.cursor !== undefined && !CURSOR.test(input.cursor)) throw new AppError('invalid', 'einvoice.cursor_invalid');
        const rows = await tx.submissions(input.filter ?? 'attention', input.cursor === undefined ? undefined : BigInt(input.cursor), limit + 1, ctx.clock.now());
        const items = rows.slice(0, limit);
        const last = items.at(-1);
        return { items, nextCursor: rows.length > limit && last !== undefined ? last.icv : null };
      });
    },

    /** The ZATCA state of some documents (the invoice list asks for the ones it shows). */
    statusOf(actor: Actor | undefined, kind: 'invoice' | 'credit_note', ids: readonly string[]): Promise<Readonly<Record<string, StatusView>>> {
      return asActor(ctx, actor, 'read_orders', async (tx) => Object.fromEntries(await tx.statusOf(kind, ids.filter((id) => UUID.test(id)).slice(0, 100), ctx.clock.now())));
    },

    /** The numbers the screen's banner shows. */
    attention: (actor: Actor | undefined) => asActor(ctx, actor, 'read_orders', (tx) => tx.counts(ctx.clock.now())),

    /** Whether removing the app would strand something: a unit that is active (the store reports to ZATCA; it pauses the app instead), a document not signed yet, or one not answered. */
    async hasOpenWork(storeId: string): Promise<boolean> {
      return ctx.repository.inStore(storeId, async (tx) => (await tx.unit(false))?.state === 'active' || (await tx.openWork()) > 0);
    },

    /** For the worker. */
    signDue: (limit?: number) => signDue(ctx, limit),
    reportDue: (limit?: number) => reportDue(ctx, limit),
  };
}

export type EinvoiceService = ReturnType<typeof createEinvoiceService>;
