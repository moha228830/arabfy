// The panel's HTTP client: the one place that sends the session token, reads the {code, message}
// shape of a refusal, and refuses a reply that is not what the schema says (spec 15.1: the panel is
// a client of /v1 like any other).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiError, createHttp } from '../../apps/panel/src/api/http.ts';
import { fetchDouble } from './fetch-double.ts';

const Thing = z.object({ id: z.string() });

function setup(options: { token?: string | undefined; language?: 'ar' | 'en'; onUnauthorized?: () => void } = {}) {
  const double = fetchDouble();
  const http = createHttp({
    fetch: double.fetch,
    token: () => options.token,
    language: () => options.language ?? 'ar',
    ...(options.onUnauthorized === undefined ? {} : { onUnauthorized: options.onUnauthorized }),
  });
  return { double, http };
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

describe('a request', () => {
  it('carries the session token the page stored and the interface language', async () => {
    const { double, http } = setup({ token: 'tok123', language: 'en' });
    double.answer(200, { id: 'a' });
    await http.json('GET', '/v1/stores', { schema: Thing });
    expect(double.sent[0]).toMatchObject({ url: '/v1/stores', method: 'GET', headers: { authorization: 'Bearer tok123', 'accept-language': 'en' } });
  });

  it('sends no Authorization header when there is no session', async () => {
    const { double, http } = setup();
    double.answer(200, { id: 'a' });
    await http.json('GET', '/v1/stores', { schema: Thing });
    expect(double.sent[0]?.headers['authorization']).toBeUndefined();
  });

  it('sends a JSON body with its content type', async () => {
    const { double, http } = setup({ token: 't' });
    double.answer(201, { id: 'a' });
    await http.json('POST', '/v1/x', { body: { titleAr: 'تيشيرت' }, schema: Thing });
    expect(double.sent[0]).toMatchObject({ method: 'POST', body: { titleAr: 'تيشيرت' }, headers: { 'content-type': 'application/json' } });
  });

  it('writes a query string, skipping what is undefined and encoding the rest', async () => {
    const { double, http } = setup();
    double.answer(200, { id: 'a' });
    await http.json('GET', '/v1/x', { query: { q: 'قميص أحمر & co', limit: 5, status: undefined }, schema: Thing });
    expect(double.sent[0]?.url).toBe(`/v1/x?q=${encodeURIComponent('قميص أحمر & co')}&limit=5`);
  });

  it('returns what the schema parsed', async () => {
    const { double, http } = setup();
    double.answer(200, { id: 'a', extra: 1 });
    expect(await http.json('GET', '/v1/x', { schema: Thing })).toEqual({ id: 'a' });
  });

  it('answers nothing for a 204', async () => {
    const { double, http } = setup();
    double.answer(204);
    await expect(http.empty('DELETE', '/v1/x')).resolves.toBeUndefined();
  });
});

describe('a refusal', () => {
  it('is an ApiError with the status, the code and the sentence the server wrote', async () => {
    const { double, http } = setup();
    double.answer(409, { code: 'catalog.handle_taken', message: 'هذا الرابط مستعمل، اختر غيره' });
    const error = await failure(http.json('POST', '/v1/x', { body: {}, schema: Thing }));
    expect(error).toMatchObject({ status: 409, code: 'catalog.handle_taken', message: 'هذا الرابط مستعمل، اختر غيره' });
  });

  it('keeps the details beside the sentence', async () => {
    const { double, http } = setup();
    double.answer(400, { code: 'content.value_invalid', message: 'x', details: { field: 'city', reason: 'required' } });
    const error = await failure(http.json('POST', '/v1/x', { body: {}, schema: Thing }));
    expect(error.details).toEqual({ field: 'city', reason: 'required' });
  });

  it('tells the page a session is gone on a 401, and still throws', async () => {
    let told = 0;
    const { double, http } = setup({ token: 'old', onUnauthorized: () => (told += 1) });
    double.answer(401, { code: 'auth.required', message: 'سجّل الدخول' });
    const error = await failure(http.json('GET', '/v1/stores', { schema: Thing }));
    expect(error.status).toBe(401);
    expect(told).toBe(1);
  });

  it('does not call a 403 a lost session', async () => {
    let told = 0;
    const { double, http } = setup({ token: 't', onUnauthorized: () => (told += 1) });
    double.answer(403, { code: 'auth.forbidden', message: 'x' });
    await failure(http.json('GET', '/v1/x', { schema: Thing }));
    expect(told).toBe(0);
  });

  it('is code network, status 0, when the connection is lost', async () => {
    const { double, http } = setup();
    double.fail();
    expect(await failure(http.json('GET', '/v1/x', { schema: Thing }))).toMatchObject({ status: 0, code: 'network' });
  });

  it('is code bad_response when a proxy answers with a page instead of JSON', async () => {
    const { double, http } = setup();
    double.answer(502, undefined, { text: '<html>Bad gateway</html>' });
    expect(await failure(http.json('GET', '/v1/x', { schema: Thing }))).toMatchObject({ status: 502, code: 'bad_response' });
  });

  it('is code bad_response when a good answer is not the shape the schema says', async () => {
    const { double, http } = setup();
    double.answer(200, { id: 7 });
    expect(await failure(http.json('GET', '/v1/x', { schema: Thing }))).toMatchObject({ status: 200, code: 'bad_response' });
  });
});

describe('an upload', () => {
  it('sends the file as the body, its own type, and its name URL encoded (the name may be Arabic)', async () => {
    const { double, http } = setup({ token: 't' });
    double.answer(201, { id: 'm' });
    const bytes = new Uint8Array([1, 2, 3]);
    await http.upload('/v1/stores/s/media', { bytes, filename: 'صورة المنتج.png', contentType: 'image/png', schema: Thing });
    const sent = double.sent[0];
    expect(sent?.method).toBe('POST');
    expect(sent?.body).toBeInstanceOf(Uint8Array);
    expect(sent?.headers).toMatchObject({ 'content-type': 'image/png', 'x-filename': encodeURIComponent('صورة المنتج.png'), authorization: 'Bearer t' });
  });

  it('falls back to octet-stream when the browser names no type', async () => {
    const { double, http } = setup();
    double.answer(201, { id: 'm' });
    await http.upload('/v1/stores/s/media', { bytes: new Uint8Array([1]), filename: 'a.bin', contentType: '', schema: Thing });
    expect(double.sent[0]?.headers['content-type']).toBe('application/octet-stream');
  });
});
