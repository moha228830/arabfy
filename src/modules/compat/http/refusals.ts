// Where a Refusal becomes the answer: nobel's `{ error }` with the status the
// page tests (`e.status === 401` shows the guidance line under a refused
// sign-in; a 401 with a session ends it, so a handler never answers 401 for a
// wrong confirmation).
import type { FastifyReply } from 'fastify';
import { isRefusal } from '../application/refusal.ts';

/** Runs `work` and sends its body; a Refusal is sent as `{ error }`, anything else goes to the kernel's handler. */
export async function answering(reply: FastifyReply, work: () => Promise<unknown>, status = 200): Promise<unknown> {
  try {
    const body = await work();
    return await reply.code(status).send(body);
  } catch (error) {
    if (!isRefusal(error)) throw error;
    if (error.retryAfterSeconds !== undefined) void reply.header('retry-after', String(error.retryAfterSeconds));
    return reply.code(error.status).send({ error: error.message, ...(error.detail === undefined ? {} : { detail: error.detail }) });
  }
}
