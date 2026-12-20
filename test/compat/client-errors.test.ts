// `POST /api/errors/client`: the page's own error reports. They are taken with
// no session, logged under the request's trace id with nothing that names the
// reporter, cut to size, and limited per address.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { errorOf } from './kit.ts';
import { createStartRig, type StartRig } from './start-kit.ts';

let rig: StartRig;
beforeEach(async () => {
  await rig?.close();
  rig = await createStartRig();
});
afterAll(async () => {
  await rig.close();
});

/** The `page.error` lines the server wrote, parsed. */
function reports(): Record<string, unknown>[] {
  return rig.logs
    .flatMap((chunk) => chunk.split('\n'))
    .filter((line) => line.includes('page.error'))
    .map((line) => {
      const parsed: unknown = JSON.parse(line);
      return typeof parsed === 'object' && parsed !== null ? Object.fromEntries(Object.entries(parsed)) : {};
    });
}

const lineOf = (entry: Record<string, unknown> | undefined): Record<string, unknown> => {
  const line = entry?.['pageError'];
  return typeof line === 'object' && line !== null ? Object.fromEntries(Object.entries(line)) : {};
};

describe('POST /api/errors/client', () => {
  it('answers 202 {accepted: true} to a visitor, as nobel does, and logs the report under the trace id', async () => {
    const reply = await rig.request('POST', '/api/errors/client', {
      token: null,
      body: { message: 'x is undefined', source: '/app.js', line: 12, column: 4, stack: 'at f (/app.js:12:4)', page: '/projects', agent: 'Chrome' },
    });
    expect([reply.status, reply.body]).toEqual([202, { accepted: true }]);
    expect(lineOf(reports()[0])).toMatchObject({ traceId: reply.headers['x-request-id'], message: 'x is undefined', source: '/app.js', line: 12, column: 4, page: '/projects', agent: 'Chrome' });
  });

  it('cuts every field to its size', async () => {
    await rig.request('POST', '/api/errors/client', {
      token: null,
      body: { message: 'm'.repeat(900), source: 's'.repeat(900), stack: 'k'.repeat(4000), page: 'p'.repeat(900), agent: 'a'.repeat(900) },
    });
    const line = lineOf(reports()[0]);
    expect([line['message'], line['source'], line['stack'], line['page'], line['agent']].map((value) => String(value).length)).toEqual([500, 300, 1500, 300, 200]);
  });

  it('keeps no personal data: no e-mail, no number, no query string, no token, no address', async () => {
    const token = rig.token;
    await rig.request('POST', '/api/errors/client', {
      ip: '203.0.113.77',
      body: {
        message: 'failed for sara@example.com on +974 5000 1234',
        source: 'https://arabfy.test/app.js?token=abc123&email=a@b.co',
        stack: 'at https://arabfy.test/x.js?session=secret#frag',
        page: '/projects',
      },
    });
    const logged = rig.logs.join('');
    for (const secret of ['sara@example.com', '5000 1234', 'abc123', 'a@b.co', 'session=secret', '203.0.113.77', token]) expect(logged, secret).not.toContain(secret);
    expect(lineOf(reports()[0])['message']).toBe('failed for [email] on [number]');
  });

  it('logs nothing for a report that says nothing, and still answers 202', async () => {
    const reply = await rig.request('POST', '/api/errors/client', { token: null, body: { source: '/app.js' } });
    expect(reply.status).toBe(202);
    expect(reports()).toHaveLength(0);
  });

  it('refuses a body over 8 KB', async () => {
    const reply = await rig.request('POST', '/api/errors/client', { token: null, body: { message: 'x', stack: 'k'.repeat(9000) } });
    expect(reply.status).toBe(413);
    expect(reports()).toHaveLength(0);
  });

  it('limits each address to ten reports a minute, and asks the eleventh to wait', async () => {
    for (let i = 0; i < 10; i += 1) expect((await rig.request('POST', '/api/errors/client', { token: null, ip: '198.51.100.1', body: { message: `e${String(i)}` } })).status).toBe(202);
    const eleventh = await rig.request('POST', '/api/errors/client', { token: null, ip: '198.51.100.1', body: { message: 'e11' } });
    expect(eleventh.status).toBe(429);
    expect(typeof errorOf(eleventh)).toBe('string');
    expect(Number(eleventh.headers['retry-after'])).toBeGreaterThan(0);
    expect(reports()).toHaveLength(10);
    const other = await rig.request('POST', '/api/errors/client', { token: null, ip: '198.51.100.2', body: { message: 'fine' } });
    expect(other.status).toBe(202);
  });
});
