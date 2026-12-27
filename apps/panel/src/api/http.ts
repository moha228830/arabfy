// The panel's one door to /v1 (spec 15.1): it sends the session token the page stored, asks for the
// language of the interface, reads a refusal as `{ code, message, details? }`, and checks every good
// answer against the schema of the call before anything else sees it, so a screen never holds a value
// the server did not mean. No other module in the panel calls `fetch`.
import './zod-setup.ts';
import { z } from 'zod';
import type { Lang } from '../lib/lang.ts';

/** What went wrong with a call: the server's own words when it spoke, `network` or `bad_response` when it did not. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(status: number, code: string, message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface HttpDeps {
  readonly fetch: typeof fetch;
  readonly token: () => string | undefined;
  readonly language: () => Lang;
  /** Called when the server says the session is gone (401); the call still fails. */
  readonly onUnauthorized?: () => void;
  /** A store now asks for two-step sign-in that this account has not set up (spec 18.13): the store list says which. */
  readonly onStoreLocked?: () => void;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Query = Readonly<Record<string, string | number | undefined>>;

interface CallOptions {
  readonly query?: Query;
  readonly body?: unknown;
}

export interface UploadOptions<T> {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly filename: string;
  readonly contentType: string;
  readonly schema: z.ZodType<T>;
}

export interface Http {
  json<T>(method: Method, path: string, options: CallOptions & { readonly schema: z.ZodType<T> }): Promise<T>;
  empty(method: Method, path: string, options?: CallOptions): Promise<void>;
  upload<T>(path: string, options: UploadOptions<T>): Promise<T>;
  /** A file the server hands over (a carrier's label): the bytes, read with the session the page holds. */
  file(path: string): Promise<Blob>;
}

const Problem = z.object({ code: z.string(), message: z.string(), details: z.record(z.string(), z.unknown()).optional() });

function withQuery(path: string, query: Query | undefined): string {
  if (query === undefined) return path;
  const parts = Object.entries(query).flatMap(([name, value]) => (value === undefined ? [] : [`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`]));
  return parts.length === 0 ? path : `${path}?${parts.join('&')}`;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const jsonInit = (body: unknown): { headers?: Record<string, string>; body?: string } =>
  body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };

async function parsed<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await readJson(response));
  if (!result.success) throw new ApiError(response.status, 'bad_response', '');
  return result.data;
}

export function createHttp(deps: HttpDeps): Http {
  async function send(method: Method, url: string, init: { readonly headers?: Readonly<Record<string, string>>; readonly body?: BodyInit }): Promise<Response> {
    const token = deps.token();
    const headers: Record<string, string> = { accept: 'application/json', 'accept-language': deps.language(), ...init.headers };
    if (token !== undefined) headers['authorization'] = `Bearer ${token}`;
    let response: Response;
    try {
      response = await deps.fetch(url, { method, headers, ...(init.body === undefined ? {} : { body: init.body }) });
    } catch {
      throw new ApiError(0, 'network', '');
    }
    if (response.ok) return response;
    const body = await readJson(response);
    if (response.status === 401) deps.onUnauthorized?.();
    const problem = Problem.safeParse(body);
    if (!problem.success) throw new ApiError(response.status, 'bad_response', '');
    if (problem.data.code === 'store.mfa_required') deps.onStoreLocked?.();
    throw new ApiError(response.status, problem.data.code, problem.data.message, problem.data.details);
  }

  return {
    async json(method, path, options) {
      return parsed(await send(method, withQuery(path, options.query), jsonInit(options.body)), options.schema);
    },
    async empty(method, path, options = {}) {
      await send(method, withQuery(path, options.query), jsonInit(options.body));
    },
    async upload(path, options) {
      const contentType = options.contentType === '' ? 'application/octet-stream' : options.contentType;
      const response = await send('POST', path, { headers: { 'content-type': contentType, 'x-filename': encodeURIComponent(options.filename) }, body: options.bytes });
      return parsed(response, options.schema);
    },
    async file(path) {
      return (await send('GET', path, {})).blob();
    },
  };
}
