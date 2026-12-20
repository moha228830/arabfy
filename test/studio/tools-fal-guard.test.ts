// SEC-5 at the image provider: the address fal returns is influenced by someone
// else, so the picture is fetched by the one guarded fetch, with a cap, picture
// types only, and no key. A refusal of the guard is a typed provider error that
// says nothing of the address.
import { describe, expect, it } from 'vitest';
import { FetchGuardError, type FetchGuardCode, type GuardedFetch, type GuardedFetchOptions } from '../../src/kernel/http/fetch-guard.ts';
import { ImageProviderError, type ProviderImageRequest } from '../../src/modules/studio/application/tools/index.ts';
import { createFalImageProvider } from '../../src/modules/studio/infra/tools/fal-image-provider.ts';
import { pngBytes } from '../../src/modules/studio/infra/tools/fake-image-provider.ts';

const KEY = 'fal-KEY-guard-secret'; // gitleaks:allow (fake key)
const REQUEST: ProviderImageRequest = { prompt: 'a lamp', shape: 'square', format: 'png' };
const ADDRESS = 'https://v3b.fal.media/files/abc/lamp.png';

const falAnswer = (): Response => new Response(JSON.stringify({ images: [{ url: ADDRESS }] }), { status: 200, headers: { 'content-type': 'application/json' } });

interface Download {
  readonly url: string;
  readonly options: GuardedFetchOptions;
}

function rig(answer: (() => Awaited<ReturnType<GuardedFetch>>) | FetchGuardCode) {
  const downloads: Download[] = [];
  const apiCalls: string[] = [];
  const download: GuardedFetch = (url, options = {}) => {
    downloads.push({ url: String(url), options });
    if (typeof answer === 'string') return Promise.reject(new FetchGuardError(answer));
    return Promise.resolve(answer());
  };
  const fetchApi: typeof fetch = (input) => {
    apiCalls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    return Promise.resolve(falAnswer());
  };
  const provider = createFalImageProvider({ apiKey: KEY, fetch: fetchApi, download });
  return { provider, downloads, apiCalls };
}

const picture = () => ({ status: 200, ok: true, url: ADDRESS, contentType: 'image/png', bytes: pngBytes() });

async function failureOf(run: Promise<unknown>): Promise<ImageProviderError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof ImageProviderError) return error;
    throw error;
  }
  throw new Error('expected the provider to fail');
}

describe('the picture download', () => {
  it('goes through the guarded fetch, only after the key call, with a cap and picture types and no key', async () => {
    const { provider, downloads, apiCalls } = rig(picture);
    const image = await provider.generate(REQUEST, new AbortController().signal);
    expect(image.bytes.byteLength).toBeGreaterThan(0);
    expect(apiCalls).toEqual(['https://fal.run/fal-ai/flux/schnell']);
    expect(downloads).toHaveLength(1);
    expect(downloads[0]?.url).toBe(ADDRESS);
    expect(downloads[0]?.options.maxBytes).toBe(8 * 1024 * 1024);
    expect(downloads[0]?.options.allowedContentTypes).toContain('image/png');
    expect(downloads[0]?.options.allowedContentTypes).not.toContain('image/svg+xml');
    expect(downloads[0]?.options.headers).toBeUndefined();
  });

  it.each([
    ['blocked_address', 'unknown', false],
    ['blocked_scheme', 'unknown', false],
    ['too_many_redirects', 'unknown', false],
    ['too_large', 'unknown', false],
    ['content_type', 'unknown', false],
    ['invalid_url', 'unknown', false],
    ['timeout', 'timeout', true],
    ['aborted', 'timeout', true],
    ['network', 'unavailable', true],
    ['dns_failed', 'unavailable', true],
  ] as const)('a guard refusal %s is a %s provider error', async (code, kind, retryable) => {
    const { provider } = rig(code);
    const error = await failureOf(provider.generate(REQUEST, new AbortController().signal));
    expect(error).toMatchObject({ kind, retryable });
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain('fal.media');
  });

  it('a download the server refuses is typed by its status', async () => {
    const { provider } = rig(() => ({ status: 503, ok: false, url: ADDRESS, contentType: undefined, bytes: new Uint8Array() }));
    const error = await failureOf(provider.generate(REQUEST, new AbortController().signal));
    expect(error).toMatchObject({ kind: 'unavailable', retryable: true, status: 503 });
  });

  it('an empty picture is refused', async () => {
    const { provider } = rig(() => ({ ...picture(), bytes: new Uint8Array() }));
    expect((await failureOf(provider.generate(REQUEST, new AbortController().signal))).kind).toBe('unknown');
  });
});
