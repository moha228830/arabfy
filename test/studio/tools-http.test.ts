// The door's HTTP edge: every refusal is the typed body the workshop client
// reads ({ error: { code, message } }), nothing malformed reaches a use case, a
// body over the limit is cut at the parser, and a use case that breaks answers
// with a generic failure that carries none of its own words.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createToolsHarness, type ToolsHarness } from './support/tools-harness.ts';

const typed = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

let h: ToolsHarness;
let token: string;
beforeAll(async () => {
  h = await createToolsHarness({
    bodyLimits: { generateImages: 8192, readStore: 64, checkTheme: 4096 },
    gate: () => Promise.reject(new Error('SECRET internal gate failure at /srv/arabfy/x.ts')),
  });
  token = (await h.newJob()).token;
});
afterAll(async () => {
  await h.close();
});

const good = { prompt: 'a lamp', out: 'assets/lamp.jpg', shape: 'square' };

describe('bodies are validated before any use case runs', () => {
  it.each([
    ['no images', { images: [] }],
    ['nine images', { images: Array.from({ length: 9 }, (_, i) => ({ ...good, out: `assets/l${String(i)}.jpg` })) }],
    ['an unknown shape', { images: [{ ...good, shape: 'round' }] }],
    ['a path outside assets', { images: [{ ...good, out: 'layout/lamp.jpg' }] }],
    ['a path that climbs', { images: [{ ...good, out: 'assets/../../lamp.jpg' }] }],
    ['an absolute path', { images: [{ ...good, out: '/assets/lamp.jpg' }] }],
    ['a backslash path', { images: [{ ...good, out: 'assets\\lamp.jpg' }] }],
    ['a non-image extension', { images: [{ ...good, out: 'assets/lamp.js' }] }],
    ['two images with one name', { images: [good, good] }],
    ['an empty prompt', { images: [{ ...good, prompt: '   ' }] }],
    ['a prompt that is far too long', { images: [{ ...good, prompt: 'x'.repeat(5000) }] }],
    ['a field nobody defined', { images: [good], extra: 1 }],
    ['images that are not a list', { images: 'lamp' }],
    ['no body fields at all', {}],
  ])('generate_images refuses %s with 400 bad_request', async (_name, body) => {
    const res = await h.call('generate_images', token, body);
    expect(res.status).toBe(400);
    expect(typed.parse(res.json).error.code).toBe('bad_request');
    expect(h.provider.calls).toHaveLength(0);
  });

  it.each([
    ['files that are not a list', { files: 'x' }],
    ['a file with an unknown encoding', { files: [{ path: 'a.liquid', encoding: 'latin1', content: 'x' }] }],
    ['a file without content', { files: [{ path: 'a.liquid', encoding: 'utf8' }] }],
    ['an extra field', { files: [], note: 'x' }],
    ['no files field', {}],
  ])('check_theme refuses %s with 400', async (_name, body) => {
    const res = await h.call('check_theme', token, body);
    expect(res.status).toBe(400);
    expect(typed.parse(res.json).error.code).toBe('bad_request');
  });

  it('read_store takes no input: anything in the body is refused', async () => {
    expect((await h.call('read_store', token, { storeId: 'someone-else' })).status).toBe(400);
  });

  it('says where the body is wrong and never repeats its values', async () => {
    const res = await h.call('generate_images', token, { images: [{ ...good, prompt: 'KEEP-OUT-OF-LOGS', shape: 'round' }] });
    const message = typed.parse(res.json).error.message;
    expect(message).toContain('images');
    expect(message).not.toContain('KEEP-OUT-OF-LOGS');
  });

  it('an unreadable body is 400, a non-JSON content type is 415, both typed', async () => {
    const broken = await h.call('generate_images', token, '{"images": [');
    expect(broken.status).toBe(400);
    expect(typed.parse(broken.json).error.code).toBe('bad_request');
    const text = await h.app.inject({ method: 'POST', url: '/tools/read_store', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/xml' }, payload: '<a/>' });
    expect(text.statusCode).toBe(415);
    expect(typed.parse(JSON.parse(text.body)).error.code).toBe('unsupported_media_type');
  });

  it('an empty body is the same as {} for the tool that takes no input', async () => {
    const res = await h.app.inject({ method: 'POST', url: '/tools/read_store', headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).not.toBe(400);
  });
});

describe('the body size limit', () => {
  it('cuts a body over the tool\'s own limit with 413 and reads no more of it', async () => {
    const res = await h.call('generate_images', token, { images: [{ ...good, prompt: 'x'.repeat(9000) }] });
    expect(res.status).toBe(413);
    expect(typed.parse(res.json).error.code).toBe('too_large');
    expect((await h.call('read_store', token, { pad: 'x'.repeat(200) })).status).toBe(413);
  });

  it('judges a token before it reads a big body: a stranger gets 401, not a chance to fill memory', async () => {
    const res = await h.call('generate_images', 'stranger', { images: [{ ...good, prompt: 'x'.repeat(9000) }] });
    expect(res.status).toBe(401);
  });
});

describe('everything else is typed and plain', () => {
  it('an unknown tool is 404, a wrong method is 405 with Allow', async () => {
    const missing = await h.call('delete_products', token, {});
    expect(missing.status).toBe(404);
    expect(typed.parse(missing.json).error.code).toBe('not_found');
    const get = await h.app.inject({ method: 'GET', url: '/tools/read_store', headers: { authorization: `Bearer ${token}` } });
    expect(get.statusCode).toBe(405);
    expect(get.headers['allow']).toBe('POST');
    expect(typed.parse(JSON.parse(get.body)).error.code).toBe('method_not_allowed');
  });

  it('a use case that throws is a 500 tool_failed with none of its own words, audited as failed', async () => {
    const before = h.audit.length;
    const res = await h.call('check_theme', token, { files: [] });
    expect(res.status).toBe(500);
    const body = typed.parse(res.json);
    expect(body.error.code).toBe('tool_failed');
    expect(JSON.stringify(res.json)).not.toContain('SECRET');
    expect(h.audit.slice(before)).toMatchObject([{ tool: 'check_theme', outcome: 'failed', code: 'tool_failed', status: 500 }]);
    expect(h.lines.join('\n')).not.toContain('SECRET');
  });

  it('never lets an answer be cached', async () => {
    const res = await h.call('generate_images', token, {});
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('audits a bad body as refused, with its code and counts, and nothing from the body', async () => {
    const before = h.audit.length;
    await h.call('generate_images', token, { images: [{ ...good, prompt: 'KEEP-OUT-OF-LOGS', shape: 'round' }] });
    expect(h.audit.slice(before)).toMatchObject([{ tool: 'generate_images', outcome: 'refused', code: 'bad_request', status: 400 }]);
    expect(h.lines.join('\n')).not.toContain('KEEP-OUT-OF-LOGS');
  });
});
