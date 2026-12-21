// The trial's "no index" switch: with INDEXING=off every answer of a known host says noindex, nofollow, and /robots.txt
// disallows everything; with it on nothing changes.
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { installIndexing } from '../../src/kernel/http/indexing.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';

const urls: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.sawiha.net', storesDomain: 'shop.sawiha.net' };
const HOSTS = ['arabfy.sawiha.net', 'admin.arabfy.sawiha.net', 'cafe.shop.sawiha.net', 'checkout.shop.sawiha.net', 'media.shop.sawiha.net', 'abcdef0123456789abcd--cafe.shop.sawiha.net'];

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function build(indexing: 'on' | 'off'): Promise<FastifyInstance> {
  const server = Fastify();
  installIndexing(server, { indexing, urls });
  server.get('/page', (_req, reply) => reply.header('x-robots-tag', 'noindex').type('text/html').send('<p>hi</p>'));
  server.get('/robots.txt', (_req, reply) => reply.type('text/plain').send('User-agent: *\nAllow: /\n'));
  await server.ready();
  app = server;
  return server;
}

describe('INDEXING=off', () => {
  it('adds noindex, nofollow to every page of every known host, over what a route said', async () => {
    const server = await build('off');
    for (const host of HOSTS) {
      const res = await server.inject({ url: '/page', headers: { host } });
      expect(res.headers['x-robots-tag'], host).toBe('noindex, nofollow');
    }
  });

  it('adds it to a 404 and to a POST answer too', async () => {
    const server = await build('off');
    expect((await server.inject({ url: '/nowhere', headers: { host: 'cafe.shop.sawiha.net' } })).headers['x-robots-tag']).toBe('noindex, nofollow');
    expect((await server.inject({ method: 'POST', url: '/page', headers: { host: 'arabfy.sawiha.net' } })).headers['x-robots-tag']).toBe('noindex, nofollow');
  });

  it('answers /robots.txt with disallow all on every host, before any route', async () => {
    const server = await build('off');
    for (const host of HOSTS) {
      const res = await server.inject({ url: '/robots.txt', headers: { host } });
      expect(res.statusCode, host).toBe(200);
      expect(res.headers['content-type']).toContain('text/plain');
      expect(res.body).toBe('User-agent: *\nDisallow: /\n');
      expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    }
    const head = await server.inject({ method: 'HEAD', url: '/robots.txt', headers: { host: 'cafe.shop.sawiha.net' } });
    expect(head.statusCode).toBe(200);
  });

  it('leaves a host that is none of ours alone', async () => {
    const server = await build('off');
    const res = await server.inject({ url: '/robots.txt', headers: { host: 'other.example.org' } });
    expect(res.body).toContain('Allow: /');
    expect(res.headers['x-robots-tag']).toBeUndefined();
  });
});

describe('INDEXING=on', () => {
  it('changes nothing: the route answers, and no header is added', async () => {
    const server = await build('on');
    const robots = await server.inject({ url: '/robots.txt', headers: { host: 'cafe.shop.sawiha.net' } });
    expect(robots.body).toContain('Allow: /');
    expect(robots.headers['x-robots-tag']).toBeUndefined();
    expect((await server.inject({ url: '/page', headers: { host: 'cafe.shop.sawiha.net' } })).headers['x-robots-tag']).toBe('noindex');
  });
});
