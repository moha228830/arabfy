// The console's one door to /v1/admin: the session cookie travels by itself (same origin), every write
// carries the CSRF token the server put in a readable cookie, and a refusal is read as { code, message }.
import './zod-setup.ts';
import { z } from 'zod';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

const Problem = z.object({ code: z.string(), message: z.string() });
const CSRF_COOKIE = '__Host-csrf';

function csrfToken(): string {
  for (const part of document.cookie.split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === CSRF_COOKIE) return part.slice(at + 1).trim();
  }
  return '';
}

export interface Http {
  get<T>(path: string, schema: z.ZodType<T>, query?: Readonly<Record<string, string | number | undefined>>): Promise<T>;
  send<T>(method: 'POST' | 'PUT', path: string, body: unknown, schema: z.ZodType<T>): Promise<T>;
  /** A write that answers with nothing (204). */
  do(method: 'POST' | 'PUT', path: string, body: unknown): Promise<void>;
}

async function parse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await response.json().catch(() => undefined));
  if (!result.success) throw new ApiError(response.status, 'bad_response', '');
  return result.data;
}

export function createHttp(language: () => 'ar' | 'en', onUnauthorized: () => void): Http {
  async function call(method: string, path: string, body: unknown): Promise<Response> {
    const headers: Record<string, string> = { accept: 'application/json', 'accept-language': language() };
    if (method !== 'GET') headers['x-csrf-token'] = csrfToken();
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await fetch(path, { method, headers, credentials: 'same-origin', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    } catch {
      throw new ApiError(0, 'network', '');
    }
    if (response.ok) return response;
    if (response.status === 401 && path !== '/v1/admin/login') onUnauthorized();
    const problem = Problem.safeParse(await response.json().catch(() => undefined));
    throw new ApiError(response.status, problem.success ? problem.data.code : 'bad_response', problem.success ? problem.data.message : '');
  }
  return {
    async get(path, schema, query = {}) {
      const parts = Object.entries(query).flatMap(([k, v]) => (v === undefined || v === '' ? [] : [`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`]));
      return parse(await call('GET', parts.length === 0 ? path : `${path}?${parts.join('&')}`, undefined), schema);
    },
    async send(method, path, body, schema) {
      return parse(await call(method, path, body), schema);
    },
    async do(method, path, body) {
      await call(method, path, body);
    },
  };
}
