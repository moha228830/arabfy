// Sends a delivery through the fetch guard (spec 18.12): https only, to addresses checked after DNS, no redirect followed
// (a POST never is), and nothing of the answer kept but its status.
import { FetchGuardError, type GuardedFetch } from '../../../kernel/http/fetch-guard.ts';
import type { Sender } from '../application/ports.ts';

const RESPONSE_MAX_BYTES = 1024 * 1024;

export function createGuardedSender(fetch: GuardedFetch): Sender {
  return {
    async send(url, { body, headers, timeoutMs }) {
      try {
        const response = await fetch(url, { method: 'POST', body: Buffer.from(body, 'utf8'), headers, timeoutMs, maxBytes: RESPONSE_MAX_BYTES });
        return { responseStatus: response.status, errorCode: response.ok ? undefined : 'http_status' };
      } catch (error) {
        if (error instanceof FetchGuardError) return { responseStatus: undefined, errorCode: error.code };
        throw error;
      }
    },
  };
}
