// The tool door's HTTP edge (spec §12.5): a Fastify plugin with one POST route
// per tool, mounted by the server under /tools (the workshop client posts to
// `${ARABFY_TOOLS_URL}/<tool>`). On every call, in this order:
//   1. the Bearer job token is verified, AFRESH, through the JobTokenVerifier
//      (nothing is cached, so a stop or an end kills the very next call);
//   2. the job's requester must hold the scope the tool needs;
//   3. only then is the body read, within the tool's own size limit, and
//      validated; nothing malformed reaches a use case;
//   4. the use case runs; an exception becomes a generic failure that carries none
//      of its words.
// Every refusal is the typed body the client reads ({ error: { code, message } }).
// One audit entry per call: job, store, tool, outcome. Never a token, never file
// contents, never a prompt.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import {
  TOOL_NAMES,
  TOOL_SCOPES,
  toolPath,
  type JobTokenClaims,
  type JobTokenVerifier,
  type ToolAudit,
  type ToolAuditEntry,
  type ToolDoor,
  type ToolErrorResponse,
  type ToolName,
} from '../application/tools/index.ts';
import { parseCheckTheme, parseGenerateImages, parseReadStore, type ParsedBody } from './tools-schemas.ts';

export interface ToolBodyLimits {
  readonly checkTheme: number;
  readonly generateImages: number;
  readonly readStore: number;
}

/** A theme is at most 30 MiB; in base64 that is 40 MiB, plus the JSON around it. */
const DEFAULT_LIMITS: ToolBodyLimits = {
  checkTheme: 42 * 1024 * 1024,
  generateImages: 64 * 1024,
  readStore: 1024,
};

export interface ToolsRoutesDeps {
  readonly verifier: JobTokenVerifier;
  readonly door: ToolDoor;
  readonly audit: ToolAudit;
  readonly bodyLimits?: Partial<ToolBodyLimits>;
}

function bearer(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  return /^Bearer\s+(\S+)$/iu.exec(header.trim())?.[1];
}

function errorBody(code: string, message: string): ToolErrorResponse {
  return { error: { code, message } };
}

/** The status of an error the parser raised for a bad body (4xx), else 500. */
function clientStatus(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return 500;
  const status = error.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : 500;
}

const PARSER_REFUSALS: Readonly<Record<number, { readonly code: string; readonly message: string }>> = {
  413: { code: 'too_large', message: 'The request body is too large for this tool.' },
  415: { code: 'unsupported_media_type', message: 'The request body must be JSON.' },
};

export function toolsRoutes(deps: ToolsRoutesDeps): FastifyPluginAsync {
  const limits: ToolBodyLimits = { ...DEFAULT_LIMITS, ...deps.bodyLimits };
  const limitOf: Readonly<Record<ToolName, number>> = { check_theme: limits.checkTheme, generate_images: limits.generateImages, read_store: limits.readStore };

  return (app: FastifyInstance) => {
    // What a request has proved so far, keyed by the request itself so no state is shared between calls.
    const claimsOf = new WeakMap<FastifyRequest, JobTokenClaims>();
    const toolOf = new WeakMap<FastifyRequest, ToolName>();
    const startOf = new WeakMap<FastifyRequest, number>();

    function record(request: FastifyRequest, outcome: ToolAuditEntry['outcome'], status: number, code?: string, counts?: Readonly<Record<string, number>>): void {
      const claims = claimsOf.get(request);
      deps.audit({
        tool: toolOf.get(request) ?? 'unknown',
        outcome,
        status,
        ms: Math.max(0, Math.round(performance.now() - (startOf.get(request) ?? performance.now()))),
        ...(code === undefined ? {} : { code }),
        ...(claims === undefined ? {} : { jobId: claims.jobId, storeId: claims.storeId }),
        ...(counts === undefined ? {} : { counts }),
      });
    }

    function refuse(request: FastifyRequest, reply: FastifyReply, status: number, code: string, message: string, outcome: 'refused' | 'failed' = 'refused'): FastifyReply {
      record(request, outcome, status, code);
      if (status === 401) reply.header('www-authenticate', 'Bearer');
      return reply.code(status).send(errorBody(code, message));
    }

    app.addHook('onRequest', (_request, reply, done) => {
      reply.header('cache-control', 'no-store');
      done();
    });
    app.setNotFoundHandler((_request, reply) => reply.code(404).send(errorBody('not_found', 'No such tool.')));
    app.setErrorHandler((error, request, reply) => {
      // A body the parser refused (not JSON, too large, wrong type) is the caller's: its own status, never the parser's message.
      const status = clientStatus(error);
      if (status === 500) return refuse(request, reply, 500, 'tool_failed', 'The tool failed.', 'failed');
      const known = PARSER_REFUSALS[status] ?? { code: 'bad_request', message: 'The request body could not be read.' };
      return refuse(request, reply, status, known.code, known.message);
    });

    /** Steps 1 and 2: who is asking, and may they. Replies and returns undefined when not. */
    async function authorize(request: FastifyRequest, reply: FastifyReply, tool: ToolName): Promise<FastifyReply | undefined> {
      toolOf.set(request, tool);
      startOf.set(request, performance.now());
      const token = bearer(request.headers.authorization);
      if (token === undefined) return refuse(request, reply, 401, 'unauthenticated', 'A job token is required.');
      let claims: JobTokenClaims | undefined;
      try {
        claims = await deps.verifier.verify(token);
      } catch {
        return refuse(request, reply, 500, 'tool_failed', 'The tool failed.', 'failed');
      }
      if (claims === undefined) return refuse(request, reply, 401, 'unauthenticated', 'This job token is not valid. The job may have ended or been stopped.');
      claimsOf.set(request, claims);
      if (!claims.scopes.includes(TOOL_SCOPES[tool])) {
        return refuse(request, reply, 403, 'scope_missing', `This job was not asked for with the ${TOOL_SCOPES[tool]} scope, so it cannot use ${tool}.`);
      }
      return undefined;
    }

    /** Steps 3 and 4 for one tool. */
    async function run<I, O>(
      request: FastifyRequest,
      reply: FastifyReply,
      parse: (body: unknown) => ParsedBody<I>,
      work: (claims: JobTokenClaims, input: I) => Promise<O>,
      counts: (input: I, output: O) => Readonly<Record<string, number>> | undefined,
    ): Promise<FastifyReply> {
      const claims = claimsOf.get(request);
      if (claims === undefined) return refuse(request, reply, 500, 'tool_failed', 'The tool failed.', 'failed');
      const parsed = parse(request.body);
      if (!parsed.ok) return refuse(request, reply, 400, 'bad_request', parsed.message);
      try {
        const output = await work(claims, parsed.value);
        record(request, 'ok', 200, undefined, counts(parsed.value, output));
        return reply.code(200).send(output);
      } catch {
        return refuse(request, reply, 500, 'tool_failed', 'The tool failed.', 'failed');
      }
    }

    for (const tool of TOOL_NAMES) {
      const url = toolPath(tool);
      const common = {
        url,
        bodyLimit: limitOf[tool],
        onRequest: async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => authorize(request, reply, tool),
      };
      if (tool === 'check_theme') {
        app.post(url, common, (request, reply) =>
          run(request, reply, parseCheckTheme, (claims, input) => deps.door.checkTheme(claims, input), (_in, out) => ({ problems: out.problems.length })),
        );
      } else if (tool === 'generate_images') {
        app.post(url, common, (request, reply) =>
          run(request, reply, parseGenerateImages, (claims, input) => deps.door.generateImages(claims, input), (input, out) => ({
            asked: input.images.length,
            made: out.results.filter((one) => one.ok).length,
          })),
        );
      } else {
        app.post(url, common, (request, reply) => run(request, reply, parseReadStore, (claims) => deps.door.readStore(claims), () => undefined));
      }
      app.route({
        method: ['GET', 'PUT', 'PATCH', 'DELETE'],
        url,
        handler: (_request, reply) => reply.code(405).header('allow', 'POST').send(errorBody('method_not_allowed', 'Method not allowed.')),
      });
    }
    return Promise.resolve();
  };
}
