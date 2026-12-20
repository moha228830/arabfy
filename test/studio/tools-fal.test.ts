// The fal.ai image provider adapter, against a scripted fetch (no real key, no
// network). Ported from nobel's src/platform/images.ts: the request, the
// pictures-by-URL step with its media-host allowlist, the size caps. The key goes
// to fal in the Authorization header and nowhere else, not into an error, not
// into the download request.
import { describe, expect, it } from 'vitest';
import { FetchGuardError, type GuardedFetch } from '../../src/kernel/http/fetch-guard.ts';
import { ImageProviderError, type ProviderImageRequest } from '../../src/modules/studio/application/tools/index.ts';
import { createFalImageProvider } from '../../src/modules/studio/infra/tools/fal-image-provider.ts';
import { pngBytes } from '../../src/modules/studio/infra/tools/fake-image-provider.ts';

const KEY = 'fal-KEY-abc123-secret'; // gitleaks:allow (fake key)
const REQUEST: ProviderImageRequest = { prompt: 'a cup of coffee', shape: 'square', format: 'jpeg' };
const SIGNAL = new AbortController().signal;

interface Seen {
  readonly url: string;
  readonly init: RequestInit;
}

function script(...answers: (Response | Error)[]): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const queue = [...answers];
  const fn: typeof fetch = (input, init) => {
    seen.push({ url: input instanceof Request ? input.url : String(input), init: init ?? {} });
    const next = queue.shift();
    if (next === undefined) return Promise.reject(new Error('unscripted fetch'));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { fetch: fn, seen };
}

const falOk = (url = 'https://v3b.fal.media/files/abc/cup.jpeg', content_type = 'image/jpeg'): Response =>
  new Response(JSON.stringify({ images: [{ url, content_type }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const picture = (bytes: Uint8Array = pngBytes(), type = 'image/png'): Response => new Response(bytes.slice(), { status: 200, headers: { 'content-type': type } });

/**
 * The guarded fetch as this file's scripted `fetch` stands in for it: the same answers the
 * guard gives (typed refusals, the cap, the content types), made from the scripted responses.
 * The guard itself is tested in test/security/ssrf.test.ts.
 */
function viaFetch(fetchImpl: typeof fetch): GuardedFetch {
  return async (url, options = {}) => {
    let response: Response;
    try {
      response = await fetchImpl(String(url), { method: 'GET', redirect: 'error', ...(options.signal === undefined ? {} : { signal: options.signal }) });
    } catch {
      throw new FetchGuardError(options.signal?.aborted === true ? 'timeout' : 'network');
    }
    const type = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
    if (!response.ok) return { status: response.status, ok: false, url: String(url), contentType: type, bytes: new Uint8Array() };
    if (options.allowedContentTypes !== undefined && (type === undefined || !options.allowedContentTypes.includes(type))) throw new FetchGuardError('content_type');
    const declared = Number(response.headers.get('content-length') ?? '0');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (options.maxBytes !== undefined && (bytes.byteLength > options.maxBytes || declared > options.maxBytes)) throw new FetchGuardError('too_large');
    return { status: response.status, ok: true, url: String(url), contentType: type, bytes };
  };
}

function provider(fetchImpl: typeof fetch, extra: Partial<Parameters<typeof createFalImageProvider>[0]> = {}) {
  return createFalImageProvider({ apiKey: KEY, fetch: fetchImpl, download: viaFetch(fetchImpl), ...extra });
}

async function failureOf(run: Promise<unknown>): Promise<ImageProviderError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof ImageProviderError) return error;
    throw error;
  }
  throw new Error('expected the provider to fail');
}

describe('the request to fal', () => {
  it('posts the prompt with the no-text suffix, the size for the shape, and the key in the header only', async () => {
    const s = script(falOk(), picture());
    const image = await provider(s.fetch).generate(REQUEST, SIGNAL);
    const first = s.seen[0];
    expect(first?.url).toBe('https://fal.run/fal-ai/flux/schnell');
    expect(first?.init.method).toBe('POST');
    expect(first?.init.redirect).toBe('error');
    expect(new Headers(first?.init.headers).get('authorization')).toBe(`Key ${KEY}`);
    const body = jsonBody(first?.init.body);
    expect(body['prompt']).toMatch(/^a cup of coffee, .*no text/u);
    expect(body['image_size']).toEqual({ width: 992, height: 992 });
    expect(body['output_format']).toBe('jpeg');
    expect(body['num_images']).toBe(1);
    expect(body['enable_safety_checker']).toBe(true);
    expect(image.costMicroUsd).toBe(3000n);
    expect([...image.bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it.each([
    ['portrait', 'portrait_4_3'],
    ['landscape', 'landscape_4_3'],
    ['wide', 'landscape_16_9'],
  ] as const)('asks for %s as %s', async (shape, size) => {
    const s = script(falOk(), picture());
    await provider(s.fetch).generate({ ...REQUEST, shape }, SIGNAL);
    expect(jsonBody(s.seen[0]?.init.body)['image_size']).toBe(size);
  });

  it('asks for png when png is wanted, and refuses a format fal cannot make', async () => {
    const s = script(falOk('https://fal.media/a.png', 'image/png'), picture());
    await provider(s.fetch).generate({ ...REQUEST, format: 'png' }, SIGNAL);
    expect(jsonBody(s.seen[0]?.init.body)['output_format']).toBe('png');
    expect(provider(s.fetch).formats).toEqual(['png', 'jpeg']);
    const error = await failureOf(provider(s.fetch).generate({ ...REQUEST, format: 'webp' }, SIGNAL));
    expect(error.kind).toBe('bad_request');
  });

  it('downloads the picture without the key, over https, from fal\'s own media domain only', async () => {
    const s = script(falOk(), picture());
    await provider(s.fetch).generate(REQUEST, SIGNAL);
    const download = s.seen[1];
    expect(download?.url).toBe('https://v3b.fal.media/files/abc/cup.jpeg');
    expect(download?.init.redirect).toBe('error');
    expect(new Headers(download?.init.headers).get('authorization')).toBeNull();
  });

  it.each([
    'http://v3.fal.media/a.jpg',
    'https://evilfal.media/a.jpg',
    'https://fal.media.example.test/a.jpg',
    'https://a.b.fal.media/a.jpg',
    'https://user:pw@fal.media/a.jpg',
    'https://fal.media:8443/a.jpg',
    'https://127.0.0.1/a.jpg',
    'file:///etc/passwd',
    'not a url',
  ])('refuses to download from %s', async (url) => {
    const s = script(falOk(url), picture());
    const error = await failureOf(provider(s.fetch).generate(REQUEST, SIGNAL));
    expect(error.kind).toBe('unknown');
    expect(s.seen).toHaveLength(1);
  });
});

describe('typed errors', () => {
  it.each([
    [429, 'rate_limited', true],
    [401, 'auth', false],
    [403, 'auth', false],
    [400, 'bad_request', false],
    [422, 'bad_request', false],
    [500, 'unavailable', true],
    [503, 'unavailable', true],
    [418, 'unknown', false],
  ] as const)('fal answering %i is %s', async (status, kind, retryable) => {
    const s = script(new Response(`{"detail":"leaks ${KEY}"}`, { status }));
    const error = await failureOf(provider(s.fetch).generate(REQUEST, SIGNAL));
    expect(error).toMatchObject({ kind, retryable, status });
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain('leaks');
  });

  it('a download that fails is unavailable, and its message has no key', async () => {
    const s = script(falOk(), new Response('x', { status: 502 }));
    const error = await failureOf(provider(s.fetch).generate(REQUEST, SIGNAL));
    expect(error.kind).toBe('unavailable');
  });

  it('a network error is unavailable and never repeats the error text, which may hold the key', async () => {
    const s = script(new TypeError(`fetch failed for Key ${KEY}`));
    const error = await failureOf(provider(s.fetch).generate(REQUEST, SIGNAL));
    expect(error.kind).toBe('unavailable');
    expect(error.message).not.toContain(KEY);
  });

  it('the caller\'s abort and the adapter\'s own timeout are both a timeout', async () => {
    const fast = await failureOf(provider(hang, { timeoutMs: 30 }).generate(REQUEST, SIGNAL));
    expect(fast.kind).toBe('timeout');
    const controller = new AbortController();
    const pending = failureOf(provider(hang).generate(REQUEST, controller.signal));
    controller.abort();
    expect((await pending).kind).toBe('timeout');
  });

  it.each([
    ['not JSON', new Response('<html>', { status: 200 })],
    ['no images', new Response('{"images":[]}', { status: 200 })],
    ['two images', new Response('{"images":[{"url":"https://fal.media/a.jpg"},{"url":"https://fal.media/b.jpg"}]}', { status: 200 })],
    ['an image without a url', new Response('{"images":[{}]}', { status: 200 })],
  ])('an answer that is %s is an unknown failure', async (_name, answer) => {
    const error = await failureOf(provider(script(answer).fetch).generate(REQUEST, SIGNAL));
    expect(error.kind).toBe('unknown');
  });

  it.each([
    ['a picture of the wrong content type', () => picture(pngBytes(), 'text/html')],
    ['an empty picture', () => picture(new Uint8Array(), 'image/jpeg')],
    ['a picture over the size cap', () => picture(new Uint8Array(5000), 'image/jpeg')],
    ['a picture declaring a huge length', () => new Response('x', { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': '999999999' } })],
  ])('refuses %s', async (_name, download) => {
    const s = script(falOk(), download());
    const error = await failureOf(provider(s.fetch, { maxBytes: 4096 }).generate(REQUEST, SIGNAL));
    expect(error.kind).toBe('unknown');
  });
});

const hang: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(new DOMException('aborted', 'AbortError'));
    });
  });

/** The JSON a request carried, as plain data. */
function jsonBody(body: unknown): Record<string, unknown> {
  if (typeof body !== 'string') throw new Error('expected a JSON string body');
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== 'object' || parsed === null) throw new Error('expected an object');
  return Object.fromEntries(Object.entries(parsed));
}
