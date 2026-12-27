// Giving a document its place in the chain (spec 18.9, ZTC-6): lock the unit's row, take the next number and the hash of the document before,
// have the app make and sign the XML (no network), store it, and move the unit's counter and hash, all in one transaction. Two documents never
// take the same number or the same previous hash, and a rollback leaves no hole.
import { AppError } from '../../../kernel/errors.ts';
import type { DocumentToSign } from '../domain/document.ts';
import type { Context } from './context.ts';

const PER_STORE_PER_RUN = 100;

/** Signs the oldest document of the store that has no place yet. `idle`: nothing waits, or the app is not on; `signed`: one more is in the chain. */
export async function signNext(ctx: Context, storeId: string): Promise<'signed' | 'idle'> {
  return ctx.repository.inStore(storeId, async (tx) => {
    const unit = await tx.unit(true);
    if (unit === undefined || unit.state !== 'active') return 'idle';
    const next = await tx.nextPending();
    if (next === undefined) return 'idle';
    const invoicer = await ctx.invoicers.invoicerFor(storeId, 'new');
    if (invoicer === undefined) return 'idle';
    const frozen = await ctx.documents.read(storeId, next.kind, next.id);
    if (frozen === undefined) throw new AppError('internal', 'einvoice.document_missing');
    const at = ctx.clock.now();
    const icv = unit.icv + 1n;
    const note = frozen.note;
    const doc: DocumentToSign = {
      kind: next.kind,
      number: note === undefined ? frozen.invoice.number : note.number,
      uuid: ctx.newId(),
      issuedAt: note === undefined ? frozen.invoice.issuedAt : note.issuedAt,
      icv,
      pih: unit.pih,
      unit,
      invoice: frozen.invoice,
      note,
    };
    const signed = invoicer.sign({ doc, signedAt: at });
    await tx.insertSubmission({ id: ctx.newId(), unitId: unit.id, icv, pih: unit.pih, kind: next.kind, documentId: next.id, documentNumber: doc.number, uuid: doc.uuid, issuedAt: next.issuedAt, signed }, at);
    await tx.dropPending(next.kind, next.id);
    await tx.moveChain(unit.id, icv, signed.hash);
    return 'signed';
  });
}

/** The worker's pass: every store with a document waiting gets its documents signed, one at a time, oldest first. */
export async function signDue(ctx: Context, limit = 50): Promise<{ readonly signed: number; readonly failed: number }> {
  let signed = 0;
  let failed = 0;
  for (const storeId of await ctx.repository.storesWithWork('sign', ctx.clock.now(), limit)) {
    try {
      for (let n = 0; n < PER_STORE_PER_RUN && (await signNext(ctx, storeId)) === 'signed'; n += 1) signed += 1;
    } catch {
      // One store's document that cannot be signed (the certificate expired, the key lost) must not stop the others; it stays waiting and is tried again.
      failed += 1;
    }
  }
  return { signed, failed };
}
