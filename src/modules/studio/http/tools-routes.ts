// The tool door's HTTP edge (spec §12.5): a Fastify plugin with one POST route
// per tool, mounted by the server under /tools (the workshop client posts to
// `${ARABFY_TOOLS_URL}/<tool>`). On every call, in this order:
//   1. the Bearer job token is verified, AFRESH, through the JobTokenVerifier
//      (nothing is cached, so a stop or an end kills the very next call);
//   2. the job's requester must hold the scope the tool needs;
//   3. only then is the body read, within the tool's own size limit, and
//      validated; nothing malformed reaches a use case;
//   4. the use case runs; an exception becomes a generic failure that carries none
//      of its words. The one exception is a refusal of our own use cases (an AppError:
//      `actor.not_own_draft`, `content.value_invalid`...): its code and details go back,
//      because the model has to know what to fix, and they are ours, never a provider's.
// A path that is no tool (a model that tries `delete_product`) is refused like any
// other call, and audited under the job, so the attempt is on record.
// Every refusal is the typed body the client reads ({ error: { code, message } }).
// One audit entry per call: job, store, tool, outcome. Never a token, never file
// contents, never a prompt.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { AppError, type ErrorKind } from '../../../kernel/errors.ts';
import {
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
import {
  parseDefineContentType,
  parseProductImages,
  parseReadUpload,
  parseUpsertCollections,
  parseUpsertEntries,
  parseUpsertPages,
  parseUpsertProducts,
} from './tools-data-schemas.ts';
import { parseCheckTheme, parseGenerateImages, parseLookAtPages, parseReadStore, type ParsedBody } from './tools-schemas.ts';

export interface ToolBodyLimits {
  readonly checkTheme: number;
  readonly generateImages: number;
  readonly readStore: number;
  /** The workshop's files, as check_theme sends them. */
  readonly lookAtPages: number;
  /** The data tools: product, collection, content and page bodies, and the upload request. */
  readonly data: number;
}

/** A theme is at most 30 MiB; in base64 that is 40 MiB, plus the JSON around it. */
const DEFAULT_LIMITS: ToolBodyLimits = {
  checkTheme: 42 * 1024 * 1024,
  generateImages: 64 * 1024,
  readStore: 1024,
  lookAtPages: 42 * 1024 * 1024,
  data: 2 * 1024 * 1024,
};

/** The status of a refusal by one of our own use cases. `internal` is a bug, and answers like any other failure. */
const STATUS_OF: Readonly<Record<ErrorKind, number>> = {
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
const MAX_DETAILS = 400;

/** Its code, then what it says about the thing: the item that failed, the field, the reason. */
function describe(error: AppError): string {
  const details = error.details === undefined ? '' : JSON.stringify(error.details);
  return details === '' ? error.code : `${error.code} ${details.length > MAX_DETAILS ? `${details.slice(0, MAX_DETAILS)}…` : details}`;
}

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

/** The last segment of a path, made safe to write down: the name a model tried, never more than a short word. */
function attemptedName(url: string): string {
  const path = url.split('?')[0] ?? '';
  const last = path.split('/').filter((part) => part !== '').at(-1) ?? 'unknown';
  return last.replaceAll(/[^a-zA-Z0-9_]/gu, '_').slice(0, 48) || 'unknown';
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
  const limitOf: Readonly<Record<ToolName, number>> = {
    check_theme: limits.checkTheme,
    generate_images: limits.generateImages,
    read_store: limits.readStore,
    upsert_products: limits.data,
    upsert_collections: limits.data,
    define_content_type: limits.data,
    upsert_entries: limits.data,
    upsert_pages: limits.data,
    read_upload: limits.data,
    product_images: limits.generateImages,
    look_at_pages: limits.lookAtPages,
  };

  return (app: FastifyInstance) => {
    // What a request has proved so far, keyed by the request itself so no state is shared between calls.
    const claimsOf = new WeakMap<FastifyRequest, JobTokenClaims>();
    const toolOf = new WeakMap<FastifyRequest, string>();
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
    // A path that is no tool is a call all the same: whoever made it holds a job token, so it is refused and audited under the job.
    app.setNotFoundHandler(async (request, reply) => {
      startOf.set(request, performance.now());
      toolOf.set(request, attemptedName(request.url));
      const token = bearer(request.headers.authorization);
      if (token !== undefined) {
        try {
          const claims = await deps.verifier.verify(token);
          if (claims !== undefined) claimsOf.set(request, claims);
        } catch {
          // An unreadable token is a token nobody can attribute: the refusal is the same.
        }
      }
      return refuse(request, reply, 404, 'not_found', 'No such tool.');
    });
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
      } catch (error) {
        // Our own use cases refuse in words the model can act on; anything else is a failure that says nothing.
        if (error instanceof AppError && error.kind !== 'internal') {
          const message = describe(error);
          return refuse(request, reply, STATUS_OF[error.kind], error.code, message, error.kind === 'unavailable' ? 'failed' : 'refused');
        }
        return refuse(request, reply, 500, 'tool_failed', 'The tool failed.', 'failed');
      }
    }

    function register<I, O>(
      tool: ToolName,
      parse: (body: unknown) => ParsedBody<I>,
      work: (claims: JobTokenClaims, input: I) => Promise<O>,
      counts: (input: I, output: O) => Readonly<Record<string, number>> | undefined,
    ): void {
      const url = toolPath(tool);
      app.post(
        url,
        {
          bodyLimit: limitOf[tool],
          onRequest: async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => authorize(request, reply, tool),
        },
        (request, reply) => run(request, reply, parse, work, counts),
      );
      app.route({
        method: ['GET', 'PUT', 'PATCH', 'DELETE'],
        url,
        handler: (_request, reply) => reply.code(405).header('allow', 'POST').send(errorBody('method_not_allowed', 'Method not allowed.')),
      });
    }

    const { door } = deps;
    register('check_theme', parseCheckTheme, (claims, input) => door.checkTheme(claims, input), (_in, out) => ({ problems: out.problems.length }));
    register('generate_images', parseGenerateImages, (claims, input) => door.generateImages(claims, input), (input, out) => ({
      asked: input.images.length,
      made: out.results.filter((one) => one.ok).length,
    }));
    register('read_store', parseReadStore, (claims) => door.readStore(claims), () => undefined);
    register('upsert_products', parseUpsertProducts, (claims, input) => door.upsertProducts(claims, input), (input, out) => ({ asked: input.products.length, made: out.products.length }));
    register('upsert_collections', parseUpsertCollections, (claims, input) => door.upsertCollections(claims, input), (input, out) => ({ asked: input.collections.length, made: out.collections.length }));
    register('define_content_type', parseDefineContentType, (claims, input) => door.defineContentType(claims, input), (input) => ({ fields: input.fields.length }));
    register('upsert_entries', parseUpsertEntries, (claims, input) => door.upsertEntries(claims, input), (input, out) => ({ asked: input.entries.length, made: out.entries.length }));
    register('upsert_pages', parseUpsertPages, (claims, input) => door.upsertPages(claims, input), (input, out) => ({ asked: input.pages.length, made: out.pages.length }));
    register('product_images', parseProductImages, (claims, input) => door.productImages(claims, input), (input, out) => ({
      asked: input.images.length,
      made: out.results.filter((one) => one.ok).length,
    }));
    register('look_at_pages', parseLookAtPages, (claims, input) => door.lookAtPages(claims, input), (_in, out) => ({ shots: out.ok ? out.shots.length : 0, refused: out.ok ? 0 : 1 }));
    register('read_upload', parseReadUpload, (claims, input) => door.readUpload(claims, input), (_in, out) => ({ files: out.files.length }));
    return Promise.resolve();
  };
}
