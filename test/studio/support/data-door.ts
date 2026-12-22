// The tool door with its data tools, built the way main.ts builds it: the real
// job-token verifier, the real catalog and content use cases on Postgres, the
// real audit log, the real upload reader over the real extraction rules, and the
// real door routes over an HTTP server. What is not real: the image side (no
// image is made here) and the PDF/Word parser, which lives in a workshop of its
// own and is replaced by a runner that answers what a parsed file would say.
import { z } from 'zod';
import Fastify, { type FastifyInstance } from 'fastify';
import { OWNER_SCOPES, type Actor } from '../../../src/kernel/actor.ts';
import { createPostgresAudit } from '../../../src/kernel/http/postgres-audit.ts';
import { createCatalogService, type CatalogService } from '../../../src/modules/catalog/index.ts';
import { createPostgresCatalog } from '../../../src/modules/catalog/infra/postgres-catalog.ts';
import { createContentService, type ContentService } from '../../../src/modules/content/index.ts';
import { createPostgresContent } from '../../../src/modules/content/infra/postgres-content.ts';
import { DEFAULT_EXTRACT_LIMITS, type ExtractRunner } from '../../../src/modules/studio/application/extract/index.ts';
import { createJobTokenVerifier } from '../../../src/modules/studio/application/jobs/token-verifier.ts';
import { createToolDoor, createUploadReader, type ToolAuditEntry, type UploadSource } from '../../../src/modules/studio/application/tools/index.ts';
import { toolsRoutes } from '../../../src/modules/studio/http/tools-routes.ts';
import { createPostgresJobStore } from '../../../src/modules/studio/infra/jobs/postgres-job-store.ts';
import { createToolAuditLog } from '../../../src/modules/studio/infra/tools/audit-log.ts';
import { createFakeImageProvider } from '../../../src/modules/studio/infra/tools/fake-image-provider.ts';
import { createPostgresImageCounter } from '../../../src/modules/studio/infra/tools/postgres-image-counter.ts';
import { PASSING_GATE, DEFAULT_CONFIG } from './tools-harness.ts';
import { portOf } from '../../support/net.ts';
import type { Clock } from '../../../src/kernel/clock.ts';
import type { TestDatabase } from '../../support/test-database.ts';

export interface FakeUpload {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface DataDoor {
  readonly app: FastifyInstance;
  /** `http://127.0.0.1:<port>/tools`. */
  readonly toolsUrl: string;
  readonly audit: ToolAuditEntry[];
  readonly catalog: CatalogService;
  readonly content: ContentService;
  /** Puts a file in a job's uploads, as the merchant's attach button would. */
  attach(jobId: string, file: FakeUpload): string;
  /** What a merchant (owner of the store) is: the actor the panel's use cases run as. */
  owner(storeId: string): Actor;
  call(tool: string, token: string | undefined, body: unknown): Promise<{ status: number; json: unknown }>;
  /** Waits until every audit line the door wrote has reached the database. */
  auditSettled(): Promise<void>;
  close(): Promise<void>;
}

/** What the parser workshop would say about a parsed file: the text the test put in the bytes after the header. */
export const READS_ITS_OWN_TEXT: ExtractRunner = {
  run: (request) => {
    const body = Buffer.from(request.bytes).toString('utf8').split('\n').slice(1).join('\n');
    return Promise.resolve({ ok: true, text: body, pages: 1, truncated: false });
  },
};

/** A file that sniffs as a PDF and whose "parsed" text is `text`. */
export function pdfSaying(name: string, text: string): FakeUpload {
  return { name, bytes: Buffer.from(`%PDF-1.7\n${text}`, 'utf8') };
}

export function textFile(name: string, text: string): FakeUpload {
  return { name, bytes: Buffer.from(text, 'utf8') };
}

export function startDataDoor(td: TestDatabase, clock: Clock, options: { readonly runner?: ExtractRunner } = {}): Promise<DataDoor> {
  return build(td, clock, options);
}

async function build(td: TestDatabase, clock: Clock, options: { readonly runner?: ExtractRunner }): Promise<DataDoor> {
  const jobStore = createPostgresJobStore(td.db);
  const catalog = createCatalogService({
    repository: createPostgresCatalog(td.db, clock),
    media: { lookup: () => Promise.resolve({ kind: 'none' }) },
    clock,
  });
  const content = createContentService({
    repository: createPostgresContent(td.db),
    mailer: { send: () => Promise.resolve() },
    stores: { resolve: () => Promise.resolve(undefined) },
    clock,
  });
  const uploads = new Map<string, { jobId: string; id: string; upload: FakeUpload }>();
  const source: UploadSource = {
    list: (claims) => Promise.resolve([...uploads.values()].filter((u) => u.jobId === claims.jobId).map((u) => ({ id: u.id, name: u.upload.name }))),
    bytes: (claims, id) => Promise.resolve([...uploads.values()].find((u) => u.jobId === claims.jobId && u.id === id)?.upload.bytes),
  };
  const door = createToolDoor({
    gate: () => Promise.resolve(PASSING_GATE),
    store: { read: () => Promise.reject(new Error('no store read here')), sample: () => Promise.reject(new Error('no store read here')) },
    images: { reserve: () => Promise.reject(new Error('no images here')), settle: () => Promise.reject(new Error('no images here')), fail: () => Promise.reject(new Error('no images here')) },
    provider: createFakeImageProvider(),
    counter: createPostgresImageCounter(td.db),
    config: DEFAULT_CONFIG,
    data: {
      catalog,
      content,
      uploads: createUploadReader({ source, extract: { limits: DEFAULT_EXTRACT_LIMITS, runner: options.runner ?? READS_ITS_OWN_TEXT } }),
      pictures: { save: () => Promise.reject(new Error('no pictures are kept here')) },
    },
  });
  const audit: ToolAuditEntry[] = [];
  const log = createToolAuditLog(createPostgresAudit({ db: td.db, clock }));
  const app = Fastify({ logger: false });
  await app.register(
    toolsRoutes({
      verifier: createJobTokenVerifier({ store: jobStore, clock }),
      door,
      audit: (entry) => {
        audit.push(entry);
        log.audit(entry);
      },
    }),
    { prefix: '/tools' },
  );
  await app.listen({ port: 0, host: '127.0.0.1' });
  let counter = 0;
  return {
    app,
    toolsUrl: `http://127.0.0.1:${String(portOf(app.server))}/tools`,
    audit,
    catalog,
    content,
    attach(jobId, upload) {
      counter += 1;
      const id = `up${String(counter)}`;
      uploads.set(`${jobId}/${id}`, { jobId, id, upload });
      return id;
    },
    owner: (storeId) => ({ kind: 'owner', id: '0192f0a0-0000-7000-8000-0000000000a1', storeId, scopes: OWNER_SCOPES }),
    async call(tool, token, body) {
      const response = await app.inject({
        method: 'POST',
        url: `/tools/${tool}`,
        headers: { 'content-type': 'application/json', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
        payload: JSON.stringify(body),
      });
      return { status: response.statusCode, json: response.body === '' ? undefined : (JSON.parse(response.body) as unknown) };
    },
    auditSettled: () => log.settled(),
    async close() {
      await app.close();
    },
  };
}

const errorBody = z.object({ error: z.object({ code: z.string() }) });
/** The code of a refusal the door answered, or '' when the answer was no refusal. */
export function errorCodeOf(json: unknown): string {
  const parsed = errorBody.safeParse(json);
  return parsed.success ? parsed.data.error.code : '';
}
const productsBody = z.object({ products: z.array(z.object({ id: z.string(), status: z.string(), variants: z.number() })) });
/** The products a successful upsert_products answered with. */
export function productsOf(json: unknown): z.infer<typeof productsBody>['products'] {
  return productsBody.parse(json).products;
}
