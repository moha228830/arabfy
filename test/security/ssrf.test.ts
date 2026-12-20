// SEC-5 and threat G-27: a fetch of an address a user, a merchant or a provider
// can influence never reaches inside the platform. Every blocked range, a DNS
// rebind between the check and the connect, a redirect into a private address,
// and the size cap. DNS is a stub and the transport is scripted: no network.
// The last block runs the real transport against a local server.
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FetchGuardError, createGuardedFetch, type FetchGuardCode } from '../../src/kernel/http/fetch-guard.ts';
import { addressProblem } from '../../src/kernel/http/ip-guard.ts';
import { ok, redirect, scriptedTransport, stubResolver, type ResolverTable, type ScriptedAnswer } from './ssrf-kit.ts';

const PUBLIC = '93.184.216.34';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

async function codeOf(run: Promise<unknown>): Promise<FetchGuardCode> {
  try {
    await run;
  } catch (error) {
    if (error instanceof FetchGuardError) return error.code;
    throw error;
  }
  throw new Error('expected the fetch to be refused');
}

// 127.0.0.1 is never allowed; the test opts in to this one address, and to http.
const local = () =>
  createGuardedFetch({ resolve: stubResolver({ 'pinned.test': ['127.0.0.1'] }).resolve, allowHttp: true, allowedAddresses: new Set(['127.0.0.1']) });

function guard(answers: Readonly<Record<string, ScriptedAnswer>>, names: ResolverTable = {}) {
  const dns = stubResolver({ 'ok.test': [PUBLIC], ...names });
  const script = scriptedTransport(answers);
  return { fetch: createGuardedFetch({ resolve: dns.resolve, transport: script.transport }), dns, script };
}

describe('SEC-5: addresses that are never reached', () => {
  const BLOCKED: readonly [string, string][] = [
    ['loopback', '127.0.0.1'],
    ['loopback', '127.255.255.254'],
    ['unspecified', '0.0.0.0'],
    ['unspecified', '0.1.2.3'],
    ['private', '10.0.0.1'],
    ['private', '10.255.255.255'],
    ['private', '172.16.0.1'],
    ['private', '172.31.255.255'],
    ['private', '192.168.0.1'],
    ['link_local', '169.254.1.1'],
    ['metadata', '169.254.169.254'],
    ['metadata', '168.63.129.16'],
    ['cgnat', '100.64.0.1'],
    ['cgnat', '100.127.255.255'],
    ['multicast', '224.0.0.1'],
    ['multicast', '239.255.255.255'],
    ['reserved', '240.0.0.1'],
    ['reserved', '255.255.255.255'],
    ['reserved', '192.0.2.1'],
    ['reserved', '198.18.0.1'],
    ['loopback', '::1'],
    ['unspecified', '::'],
    ['mapped', '::ffff:127.0.0.1'],
    ['mapped', '::ffff:7f00:1'],
    ['mapped', '::ffff:8.8.8.8'],
    ['link_local', 'fe80::1'],
    ['private', 'fc00::1'],
    ['private', 'fd12:3456::1'],
    ['metadata', 'fd00:ec2::254'],
    ['multicast', 'ff02::1'],
    ['reserved', '2002:7f00:1::'],
    ['reserved', '64:ff9b::7f00:1'],
    ['reserved', '2001:db8::1'],
    ['reserved', '::127.0.0.1'],
    ['reserved', 'fe80::1%eth0'],
  ];

  it.each(BLOCKED)('refuses %s: %s', (reason, address) => {
    expect(addressProblem(address)).toBe(reason);
  });

  it.each(['93.184.216.34', '8.8.8.8', '100.63.255.255', '100.128.0.1', '172.15.255.255', '172.32.0.1', '169.253.255.255', '1.1.1.1', '2606:2800:220:1:248:1893:25c8:1946', '2a00:1450:4001:81b::200e'])(
    'allows the public address %s',
    (address) => {
      expect(addressProblem(address)).toBeUndefined();
    },
  );

  it.each(['127.0.0.1', '10.0.0.5', '192.168.1.10', '169.254.169.254', '100.64.0.9', '[::1]', '[::ffff:127.0.0.1]', '[fd00:ec2::254]', '[fe80::1]', '0.0.0.0', '224.0.0.1'])(
    'a url naming %s is refused before any connection',
    async (host) => {
      const { fetch, script } = guard({});
      expect(await codeOf(fetch(`https://${host}/x`))).toBe('blocked_address');
      expect(script.hops).toHaveLength(0);
    },
  );

  it.each([
    ['decimal', 'https://2130706433/'],
    ['hex', 'https://0x7f.0.0.1/'],
    ['short', 'https://127.1/'],
    ['octal', 'https://0177.0.0.1/'],
    ['trailing dot', 'https://127.0.0.1./'],
  ])('a disguised loopback (%s) is read as the address it is', async (_name, url) => {
    const { fetch, script } = guard({});
    expect(await codeOf(fetch(url))).toBe('blocked_address');
    expect(script.hops).toHaveLength(0);
  });

  it('a name that resolves to a private address is refused', async () => {
    const { fetch, script } = guard({}, { 'internal.test': ['10.0.0.5'] });
    expect(await codeOf(fetch('https://internal.test/'))).toBe('blocked_address');
    expect(script.hops).toHaveLength(0);
  });

  it('a name with one public and one private answer is refused whole', async () => {
    const { fetch, script } = guard({}, { 'mixed.test': [PUBLIC, '127.0.0.1'] });
    expect(await codeOf(fetch('https://mixed.test/'))).toBe('blocked_address');
    expect(script.hops).toHaveLength(0);
  });

  it('a name that does not resolve is a DNS failure, not a connection attempt', async () => {
    const { fetch, script } = guard({});
    expect(await codeOf(fetch('https://nowhere.test/'))).toBe('dns_failed');
    expect(script.hops).toHaveLength(0);
  });

  it('a name with no answer at all is a DNS failure', async () => {
    const { fetch } = guard({}, { 'empty.test': [] });
    expect(await codeOf(fetch('https://empty.test/'))).toBe('dns_failed');
  });
});

describe('the url itself', () => {
  it('is https only', async () => {
    const { fetch, script } = guard({});
    expect(await codeOf(fetch('http://ok.test/a.png'))).toBe('blocked_scheme');
    expect(await codeOf(fetch('ftp://ok.test/a.png'))).toBe('blocked_scheme');
    expect(await codeOf(fetch('file:///etc/passwd'))).toBe('blocked_scheme');
    expect(script.hops).toHaveLength(0);
  });

  it('may be http only when the test option says so', async () => {
    const dns = stubResolver({ 'ok.test': [PUBLIC] });
    const script = scriptedTransport({ 'http://ok.test/a.png': ok(PNG) });
    const fetch = createGuardedFetch({ resolve: dns.resolve, transport: script.transport, allowHttp: true });
    expect((await fetch('http://ok.test/a.png')).ok).toBe(true);
  });

  it('refuses a url that is not one, and one that carries credentials', async () => {
    const { fetch, script } = guard({});
    expect(await codeOf(fetch('not a url'))).toBe('invalid_url');
    expect(await codeOf(fetch('https://user:pass@ok.test/'))).toBe('invalid_url');
    expect(script.hops).toHaveLength(0);
  });
});

describe('a DNS rebind between the check and the connect', () => {
  it('connects to the address that was checked, and asks DNS once per hop', async () => {
    // The first answer is public; any second question would be answered with loopback.
    const { fetch, dns, script } = guard({ 'https://rebind.test/a.png': ok(PNG) }, { 'rebind.test': { answers: [[PUBLIC], ['127.0.0.1']] } });
    const response = await fetch('https://rebind.test/a.png');
    expect(response.ok).toBe(true);
    expect(dns.asked).toEqual(['rebind.test']);
    expect(script.hops).toHaveLength(1);
    expect(script.hops[0]?.addresses).toEqual([PUBLIC]);
  });

  it('a name that answers private the second time is refused at that hop of a redirect', async () => {
    const { fetch, script } = guard(
      { 'https://rebind.test/a': redirect('https://rebind.test/b'), 'https://rebind.test/b': ok(PNG) },
      { 'rebind.test': { answers: [[PUBLIC], ['127.0.0.1']] } },
    );
    expect(await codeOf(fetch('https://rebind.test/a'))).toBe('blocked_address');
    expect(script.hops.map((h) => h.url.pathname)).toEqual(['/a']);
  });
});

describe('redirects', () => {
  it('follows a redirect to a public address and says where it ended', async () => {
    const { fetch, dns } = guard({ 'https://ok.test/a': redirect('/b'), 'https://ok.test/b': ok(PNG) });
    const response = await fetch('https://ok.test/a');
    expect(response.url).toBe('https://ok.test/b');
    expect(response.bytes).toEqual(PNG);
    expect(dns.asked).toEqual(['ok.test', 'ok.test']);
  });

  it.each(['https://169.254.169.254/latest/meta-data/', 'https://[::1]/', 'https://10.0.0.1/', 'https://internal.test/'])('refuses a redirect into %s', async (target) => {
    const { fetch, script } = guard({ 'https://ok.test/a': redirect(target, 301) }, { 'internal.test': ['192.168.0.7'] });
    expect(await codeOf(fetch('https://ok.test/a'))).toBe('blocked_address');
    expect(script.hops).toHaveLength(1);
    expect(script.closed).toEqual(['https://ok.test/a']);
  });

  it('refuses a redirect out of https and into a file', async () => {
    const down = guard({ 'https://ok.test/a': redirect('http://ok.test/b') });
    expect(await codeOf(down.fetch('https://ok.test/a'))).toBe('blocked_scheme');
    const file = guard({ 'https://ok.test/a': redirect('file:///etc/passwd') });
    expect(await codeOf(file.fetch('https://ok.test/a'))).toBe('blocked_scheme');
  });

  it('follows three hops and refuses the fourth', async () => {
    const chain = {
      'https://ok.test/0': redirect('/1', 301),
      'https://ok.test/1': redirect('/2', 307),
      'https://ok.test/2': redirect('/3', 308),
      'https://ok.test/3': ok(PNG),
    };
    expect((await guard(chain).fetch('https://ok.test/0')).url).toBe('https://ok.test/3');
    const longer = { ...chain, 'https://ok.test/3': redirect('/4'), 'https://ok.test/4': ok(PNG) };
    const { fetch, script } = guard(longer);
    expect(await codeOf(fetch('https://ok.test/0'))).toBe('too_many_redirects');
    expect(script.hops).toHaveLength(4);
  });

  it('a redirect loop ends at the cap', async () => {
    const { fetch } = guard({ 'https://ok.test/a': redirect('/a') });
    expect(await codeOf(fetch('https://ok.test/a'))).toBe('too_many_redirects');
  });

  it('a redirect without a place to go is the answer itself, not a success', async () => {
    const { fetch } = guard({ 'https://ok.test/a': { status: 302 } });
    const response = await fetch('https://ok.test/a');
    expect(response.status).toBe(302);
    expect(response.ok).toBe(false);
  });

  it('does not send the caller headers to another host', async () => {
    const dns = stubResolver({ 'ok.test': [PUBLIC], 'other.test': ['93.184.216.35'] });
    const script = scriptedTransport({ 'https://ok.test/a': redirect('https://other.test/b'), 'https://other.test/b': ok(PNG) });
    const fetch = createGuardedFetch({ resolve: dns.resolve, transport: script.transport });
    await fetch('https://ok.test/a', { headers: { authorization: 'Bearer secret' } });
    expect(script.hops[0]?.headers['authorization']).toBe('Bearer secret');
    expect(script.hops[1]?.headers['authorization']).toBeUndefined();
  });
});

describe('limits', () => {
  it('refuses a body that declares more than the cap, without reading it', async () => {
    const { fetch, script } = guard({ 'https://ok.test/big': { status: 200, headers: { 'content-type': 'image/png', 'content-length': '5000' }, chunks: [new Uint8Array(5000)] } });
    expect(await codeOf(fetch('https://ok.test/big', { maxBytes: 1000 }))).toBe('too_large');
    expect(script.pulled.get('https://ok.test/big') ?? 0).toBe(0);
    expect(script.closed).toEqual(['https://ok.test/big']);
  });

  it('stops a body that grows past the cap without declaring it', async () => {
    const chunks = Array.from({ length: 50 }, () => new Uint8Array(100));
    const { fetch, script } = guard({ 'https://ok.test/big': { status: 200, headers: { 'content-type': 'image/png' }, chunks } });
    expect(await codeOf(fetch('https://ok.test/big', { maxBytes: 1000 }))).toBe('too_large');
    expect(script.pulled.get('https://ok.test/big')).toBeLessThan(50);
    expect(script.closed).toEqual(['https://ok.test/big']);
  });

  it('lets a body of exactly the cap through', async () => {
    const { fetch } = guard({ 'https://ok.test/x': ok(new Uint8Array(1000)) });
    expect((await fetch('https://ok.test/x', { maxBytes: 1000 })).bytes.byteLength).toBe(1000);
  });

  it('a lying content-length is not believed', async () => {
    const { fetch } = guard({ 'https://ok.test/x': { status: 200, headers: { 'content-type': 'image/png', 'content-length': '10' }, chunks: [new Uint8Array(2000)] } });
    expect(await codeOf(fetch('https://ok.test/x', { maxBytes: 1000 }))).toBe('too_large');
  });

  it('gives up when the server never answers', async () => {
    const { fetch } = guard({ 'https://ok.test/slow': { hang: true } });
    expect(await codeOf(fetch('https://ok.test/slow', { timeoutMs: 40 }))).toBe('timeout');
  });

  it('gives up when the name server never answers', async () => {
    const script = scriptedTransport({});
    const fetch = createGuardedFetch({ resolve: () => new Promise<never>(() => undefined), transport: script.transport });
    expect(await codeOf(fetch('https://ok.test/x', { timeoutMs: 40 }))).toBe('timeout');
  });

  it('says so when the caller aborts', async () => {
    const { fetch } = guard({ 'https://ok.test/slow': { hang: true } });
    const controller = new AbortController();
    const running = fetch('https://ok.test/slow', { signal: controller.signal });
    controller.abort();
    expect(await codeOf(running)).toBe('aborted');
  });

  it('keeps to the content types it was given, by the type and not its parameters', async () => {
    const png = guard({ 'https://ok.test/x': ok(PNG, 'image/png; charset=binary') });
    expect((await png.fetch('https://ok.test/x', { allowedContentTypes: ['image/png', 'image/jpeg'] })).contentType).toBe('image/png');
    const html = guard({ 'https://ok.test/x': ok('<script>', 'text/html') });
    expect(await codeOf(html.fetch('https://ok.test/x', { allowedContentTypes: ['image/png'] }))).toBe('content_type');
    expect(html.script.pulled.get('https://ok.test/x') ?? 0).toBe(0);
    const bare = guard({ 'https://ok.test/x': { status: 200, chunks: [PNG] } });
    expect(await codeOf(bare.fetch('https://ok.test/x', { allowedContentTypes: ['image/png'] }))).toBe('content_type');
  });

  it('hands back a refusal status without reading its body', async () => {
    const { fetch, script } = guard({ 'https://ok.test/gone': { status: 404, headers: { 'content-type': 'text/html' }, chunks: [new Uint8Array(10)] } });
    const response = await fetch('https://ok.test/gone', { allowedContentTypes: ['image/png'] });
    expect(response.ok).toBe(false);
    expect(response.status).toBe(404);
    expect(response.bytes.byteLength).toBe(0);
    expect(script.pulled.get('https://ok.test/gone') ?? 0).toBe(0);
  });

  it('a transport that fails is a network failure that carries no text of it', async () => {
    const dns = stubResolver({ 'ok.test': [PUBLIC] });
    const fetch = createGuardedFetch({ resolve: dns.resolve, transport: () => Promise.reject(new Error('connect ECONNREFUSED 10.1.2.3:443 secret')) });
    const error = await fetch('https://ok.test/').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FetchGuardError);
    if (!(error instanceof FetchGuardError)) return;
    expect(error.code).toBe('network');
    expect(error.message).not.toContain('10.1.2.3');
  });
});

describe('the real transport, against a local server', () => {
  let server: Server;
  let port = 0;
  const seen: { host: string | undefined; url: string | undefined }[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      seen.push({ host: request.headers.host, url: request.url });
      if (request.url === '/redirect') {
        response.writeHead(302, { location: '/image.png' }).end();
      } else if (request.url === '/big') {
        response.writeHead(200, { 'content-type': 'image/png' });
        const timer = setInterval(() => response.write(Buffer.alloc(1000)), 1);
        response.on('close', () => clearInterval(timer));
      } else {
        response.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from([1, 2, 3, 4]));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    port = typeof address === 'object' && address !== null ? address.port : 0;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });


  it('connects to the address that was checked, whatever the system resolver says of the name', async () => {
    // pinned.test is in nobody's DNS: reaching the server proves the connection used the checked address.
    const response = await local()(`http://pinned.test:${String(port)}/image.png`);
    expect(Array.from(response.bytes)).toEqual([1, 2, 3, 4]);
    expect(seen.at(-1)?.host).toBe(`pinned.test:${String(port)}`);
  });

  it('follows a redirect and cuts a body at the cap', async () => {
    const guarded = local();
    expect((await guarded(`http://pinned.test:${String(port)}/redirect`)).url).toBe(`http://pinned.test:${String(port)}/image.png`);
    expect(await codeOf(guarded(`http://pinned.test:${String(port)}/big`, { maxBytes: 5000 }))).toBe('too_large');
  });

  it('still refuses the loopback when the test did not open it', async () => {
    const strict = createGuardedFetch({ resolve: stubResolver({ 'pinned.test': ['127.0.0.1'] }).resolve, allowHttp: true });
    expect(await codeOf(strict(`http://pinned.test:${String(port)}/image.png`))).toBe('blocked_address');
  });
});
