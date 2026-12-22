// BLD-10: a request with a field the relay does not allow is refused; a request
// that names another model or a higher limit is sent with the relay's values.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ASK, MODEL, createHarness, errorOf, sseText, type Harness } from './support/relay-harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});


describe('BLD-10: the relay enforces, it does not trust', () => {
  it('refuses a field that is not on the allowed list, and the provider hears nothing', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    for (const field of ['provider', 'transforms', 'plugins', 'usage', 'models', 'route', 'user', 'n']) {
      const res = await h.post(token, { ...ASK, [field]: field === 'usage' ? { include: false } : 'x' });
      expect(res.status, field).toBe(400);
      expect(errorOf(res.json())).toMatchObject({ type: 'invalid_request', code: 'field_not_allowed', field, retryable: false });
    }
    expect(h.provider.requests).toHaveLength(0);
  });

  it('sends the relay model, output limit and usage request, whatever the engine asked for', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    const res = await h.post(token, {
      ...ASK,
      model: 'openai/gpt-expensive',
      max_tokens: 1_000_000,
      max_completion_tokens: 1_000_000,
      stream_options: { include_usage: false },
      temperature: 0.2,
    });
    expect(res.status).toBe(200);
    expect(h.provider.requests).toHaveLength(1);
    const sent = h.provider.requests[0]?.body;
    expect(sent).toMatchObject({ model: MODEL, max_tokens: h.config.maxOutputTokens, temperature: 0.2, usage: { include: true } });
    expect(sent).not.toHaveProperty('max_completion_tokens');
    expect(sent?.['stream_options']).toBeUndefined();
  });

  it('asks the provider for streamed usage when the engine streams', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    await h.post(token, { ...ASK, stream: true, model: 'other/model', stream_options: { include_usage: false } });
    expect(h.provider.requests[0]?.body).toMatchObject({
      stream: true,
      model: MODEL,
      usage: { include: true },
      stream_options: { include_usage: true },
    });
  });

  it('forwards the allowed fields as they were written', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    const tools = [{ type: 'function', function: { name: 'check_theme', parameters: { type: 'object' } } }];
    await h.post(token, { ...ASK, tools, tool_choice: 'auto', stop: ['END'], response_format: { type: 'json_object' } });
    expect(h.provider.requests[0]?.body).toMatchObject({ messages: ASK.messages, tools, tool_choice: 'auto', stop: ['END'] });
  });

  it('refuses a body with no messages, and a prompt above the context limit', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    const none = await h.post(token, { temperature: 0 });
    expect(none.status).toBe(400);
    expect(errorOf(none.json())).toMatchObject({ code: 'messages_required' });
    const huge = await h.post(token, { messages: [{ role: 'user', content: 'ا'.repeat(200_000) }] });
    expect(huge.status).toBe(413);
    expect(errorOf(huge.json()).type).toBe('context_too_large');
    expect(h.provider.requests).toHaveLength(0);
  });

  it('DSN-8: counts a picture the model was shown as a picture, not as its bytes (three looks of four pictures fit in the context)', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    const picture = Buffer.from(new Uint8Array(60_000).fill(7)).toString('base64');
    const look = {
      role: 'user',
      content: [
        { type: 'text', text: 'home page, desktop' },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${picture}` } },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: picture } },
      ],
    };
    const messages = [{ role: 'user', content: 'build the store' }, ...Array.from({ length: 6 }, () => look)];
    const res = await h.post(token, { messages });
    expect(res.status).toBe(200);
    expect(h.provider.requests).toHaveLength(1);
    // The pictures are still sent to the provider as they came.
    expect(JSON.stringify(h.provider.requests[0]?.body)).toContain(picture);
  });

  it('DSN-8: still refuses a prompt of plain text above the limit, and many pictures above it too', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    const picture = Buffer.from(new Uint8Array(1000).fill(7)).toString('base64');
    const many = Array.from({ length: 80 }, () => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${picture}` } }));
    const res = await h.post(token, { messages: [{ role: 'user', content: many }] });
    expect(res.status).toBe(413);
    expect(h.provider.requests).toHaveLength(0);
  });

  it('answers a body that is not JSON with a typed 400', async () => {
    const { token } = await h.newJob();
    const res = await h.app.inject({
      method: 'POST',
      url: '/chat/completions',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.json()).type).toBe('invalid_request');
  });
});

describe('the relay has two routes and nothing else', () => {
  it('GET /models lists only the relay model, without calling the provider', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    const res = await h.get(token, '/models');
    expect(res.status).toBe(200);
    expect(res.json()).toEqual({ object: 'list', data: [{ id: MODEL, object: 'model', owned_by: 'relay' }] });
    expect(h.provider.requests).toHaveLength(0);
  });

  it('every other path is 404, and the wrong method on a known path is 405', async () => {
    const { token } = await h.newJob();
    for (const url of ['/embeddings', '/completions', '/chat', '/models/anything', '/auth/key']) {
      const res = await h.app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload: ASK });
      expect(res.statusCode, url).toBe(404);
    }
    expect((await h.app.inject({ method: 'GET', url: '/chat/completions', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(405);
    expect((await h.app.inject({ method: 'POST', url: '/models', headers: { authorization: `Bearer ${token}` }, payload: {} })).statusCode).toBe(405);
    expect(h.provider.requests).toHaveLength(0);
  });
});

describe('what a good request returns', () => {
  it('passes a JSON answer through', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200, text: 'تمام', cost: 0.0042 });
    const res = await h.post(token, ASK);
    expect(res.status).toBe(200);
    expect(res.json()).toMatchObject({ choices: [{ message: { content: 'تمام' } }] });
  });

  it('passes an SSE stream through as it is', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200, cost: 0.003 });
    const res = await h.post(token, { ...ASK, stream: true });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.body).toContain('data: {');
    expect(res.body.trimEnd().endsWith('data: [DONE]')).toBe(true);
    expect(sseText(res.body)).toBe('مرحبا');
  });
});

const tool = (name: string): object => ({ type: 'function', function: { name, parameters: { type: 'object' } } });

describe('what the build engine (dsh) sends', () => {

  it('accepts exactly the fields dsh sends, overwriting what the relay owns', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    const res = await h.post(token, {
      model: 'whatever/dsh-picked',
      messages: ASK.messages,
      stream: true,
      stream_options: { include_usage: true },
      max_completion_tokens: 4096,
      tools: [tool('read_file')],
    });
    expect(res.status).toBe(200);
    expect(h.provider.requests[0]?.body).toMatchObject({ model: MODEL, max_tokens: 4096, stream: true });
  });

  it('removes web_fetch, web_search, subagent and workflow, and passes the other tools unchanged', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    const keep = [tool('read_file'), tool('check_theme')];
    const all = [tool('web_fetch'), keep[0], tool('web_search'), tool('subagent'), keep[1], tool('workflow')];
    await h.post(token, { ...ASK, tools: all, tool_choice: 'auto' });
    expect(h.provider.requests[0]?.body['tools']).toEqual(keep);
    expect(h.provider.requests[0]?.body['tool_choice']).toBe('auto');
    expect(h.provider.requests[0]?.raw).not.toMatch(/web_fetch|web_search|subagent|workflow/);
  });

  it('sends no tools at all when only denied ones were offered, and drops a tool_choice for a denied tool', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    await h.post(token, { ...ASK, tools: [tool('subagent'), tool('workflow')], tool_choice: { type: 'function', function: { name: 'subagent' } } });
    expect(h.provider.requests[0]?.body).not.toHaveProperty('tools');
    expect(h.provider.requests[0]?.body).not.toHaveProperty('tool_choice');
  });

  it('the denied names are configuration', async () => {
    const custom = await createHarness({ deniedTools: ['read_file'] });
    try {
      const { token } = await custom.newJob();
      custom.provider.setScript({ status: 200 });
      await custom.post(token, { ...ASK, tools: [tool('read_file'), tool('web_fetch')] });
      expect(custom.provider.requests[0]?.body['tools']).toEqual([tool('web_fetch')]);
    } finally {
      await custom.close();
    }
  });

  it('refuses tools that are not a list', async () => {
    const { token } = await h.newJob();
    const res = await h.post(token, { ...ASK, tools: 'web_fetch' });
    expect(res.status).toBe(400);
    expect(errorOf(res.json())).toMatchObject({ code: 'tools_not_array' });
  });

  it('keeps the smaller output limit: a title request stays at 64, a huge one is lowered', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    await h.post(token, { ...ASK, max_completion_tokens: 64 });
    await h.post(token, { ...ASK, max_tokens: 100, max_completion_tokens: 50 });
    await h.post(token, { ...ASK, max_completion_tokens: 9_999_999 });
    await h.post(token, { ...ASK, max_completion_tokens: -5 });
    await h.post(token, { ...ASK, max_completion_tokens: 1.5 });
    const sent = h.provider.requests.map((r) => r.body['max_tokens']);
    expect(sent).toEqual([64, 50, h.config.maxOutputTokens, h.config.maxOutputTokens, h.config.maxOutputTokens]);
  });
});
