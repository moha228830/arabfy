// Who a visit is by, without saying who (spec 18.11, TRF-1): a hash of the day's salt, the store, the address and the
// browser. The address and the browser are read for this one call and never kept; a past day's salt is deleted, so the
// hash of a past day cannot be computed again.
import { createHash } from 'node:crypto';

export const SALT_BYTES = 32;
export const VISITOR_BYTES = 16;
export const SESSION_IDLE_MINUTES = 30;

/** The day a salt belongs to, in UTC: `2030-01-02`. */
export function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function visitorHash(salt: Uint8Array, storeId: string, ip: string, userAgent: string): Buffer {
  // A separator that neither an address nor a header can hold keeps two different inputs from reading the same.
  return createHash('sha256').update(salt).update(storeId).update('\0').update(ip).update('\0').update(userAgent).digest().subarray(0, VISITOR_BYTES);
}
