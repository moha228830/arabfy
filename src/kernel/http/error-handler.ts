// Turns whatever a request threw into the answer for its surface (spec 15). On
// /v1 the body is { code, message, details? }; on /api it is nobel's { error }.
// Both are built from the same typed error. A 5xx says nothing of its cause: the
// words of an unexpected error stay in the log, never in the body.
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isAppError, type ErrorKind } from '../errors.ts';
import { messageFor, pickLanguage, type MessageCatalog } from './messages.ts';

const STATUS: Readonly<Record<ErrorKind, number>> = {
  invalid: 400,
  unprocessable: 422,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  limit: 429,
  unavailable: 503,
  internal: 500,
};

interface Problem {
  readonly status: number;
  readonly kind: ErrorKind;
  readonly code: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return undefined;
  return typeof error.statusCode === 'number' ? error.statusCode : undefined;
}

/** What went wrong, in the kernel's words. */
export function problemOf(error: unknown): Problem {
  if (isAppError(error)) {
    // An unexpected-kind error carries nothing outward; a 5xx never carries details.
    const status = STATUS[error.kind];
    if (error.kind === 'internal') return { status, kind: 'internal', code: 'internal_error' };
    return { status, kind: error.kind, code: error.code, ...(error.details === undefined || status >= 500 ? {} : { details: error.details }) };
  }
  // A refusal of the parser or the router: a 4xx the caller caused.
  const status = statusOf(error);
  if (status === 413) return { status, kind: 'invalid', code: 'request.too_large' };
  if (status === 415) return { status, kind: 'invalid', code: 'request.unsupported_media_type' };
  if (status !== undefined && status >= 400 && status < 500) return { status: 400, kind: 'invalid', code: 'request.invalid' };
  return { status: 500, kind: 'internal', code: 'internal_error' };
}

export function isApiPath(url: string): boolean {
  return url === '/api' || url.startsWith('/api/') || url.startsWith('/api?');
}

export function sendProblem(request: FastifyRequest, reply: FastifyReply, messages: MessageCatalog, problem: Problem): FastifyReply {
  const message = messageFor(messages, problem.kind, problem.code, pickLanguage(request.headers['accept-language']));
  if (isApiPath(request.url)) return reply.code(problem.status).send({ error: message });
  return reply.code(problem.status).send({ code: problem.code, message, ...(problem.details === undefined ? {} : { details: problem.details }) });
}

/** A page the platform host answers an unknown path with, in place of the JSON problem. */
export interface NotFoundPage {
  readonly html: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** Asked for every unmatched request; undefined leaves the answer to the problem shape. */
export type NotFoundPageFor = (request: FastifyRequest) => NotFoundPage | undefined;

export function installErrorHandling(app: FastifyInstance, messages: MessageCatalog, pageFor?: NotFoundPageFor): void {
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const problem = problemOf(error);
    if (problem.status >= 500) request.log.error({ err: error, requestId: request.id }, 'request.failed');
    return sendProblem(request, reply, messages, problem);
  });
  app.setNotFoundHandler((request, reply) => {
    const page = pageFor?.(request);
    if (page !== undefined) {
      for (const [name, value] of Object.entries(page.headers)) void reply.header(name, value);
      return reply.code(404).type('text/html; charset=utf-8').send(page.html);
    }
    return sendProblem(request, reply, messages, { status: 404, kind: 'not_found', code: 'route.not_found' });
  });
}
