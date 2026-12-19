// A tiny Fastify server for the cookie tests. One port answers on every host
// (the browser resolves `*.localhost` to this machine; the server tells hosts
// apart by the Host header, through the real classifier). It sets the cookies
// the real system will set, and records every request it receives.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { buildSetCookie } from '../../src/kernel/http/cookies.ts';
import type { SetCookieHeader } from '../../src/kernel/http/cookies.ts';
import { classifyHost, normalizeHostHeader } from '../../src/kernel/http/hosts.ts';
import type { HostConfig, HostKind } from '../../src/kernel/http/hosts.ts';

export const PROBE_COOKIES = [
  '__Host-probe=1; Path=/; Secure; HttpOnly; SameSite=Strict',
  'plain_secure=1; Path=/; Secure',
  '__Host-nosecure=1; Path=/',
  'plain=1; Path=/',
] as const;

export const ADMIN_SESSION_VALUE = 'admin-session-secret';

export interface RecordedRequest {
  readonly kind: HostKind['kind'];
  readonly host: string;
  readonly path: string;
  readonly cookieHeader: string | undefined;
  readonly secFetchSite: string | undefined;
  readonly referer: string | undefined;
  readonly authenticated: boolean;
}

export interface HostsServer {
  readonly scheme: 'http' | 'https';
  readonly port: number;
  readonly requests: RecordedRequest[];
  reset(): void;
  close(): Promise<void>;
}

function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (header === undefined) return cookies;
  for (const part of header.split('; ')) {
    const eq = part.indexOf('=');
    if (eq > 0) cookies.set(part.slice(0, eq), part.slice(eq + 1));
  }
  return cookies;
}

function setCookies(reply: FastifyReply, cookies: readonly SetCookieHeader[]): void {
  void reply.header('set-cookie', cookies.map((cookie) => cookie.value));
}

// A throwaway self-signed certificate: the browser context ignores HTTPS errors,
// so no names are needed. This is the spec's fallback (§21) made concrete.
function selfSignedCertificate(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'arabfy-cert-'));
  try {
    const keyFile = join(dir, 'key.pem');
    const certFile = join(dir, 'cert.pem');
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', keyFile, '-out', certFile],
      { stdio: 'ignore' },
    );
    return { key: readFileSync(keyFile, 'utf8'), cert: readFileSync(certFile, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface HostsServerOptions extends HostConfig {
  readonly scheme: 'http' | 'https';
}

export async function startHostsServer(options: HostsServerOptions): Promise<HostsServer> {
  const config: HostConfig = { platformDomain: options.platformDomain, storesDomain: options.storesDomain };
  const app: FastifyInstance = options.scheme === 'https' ? Fastify({ https: selfSignedCertificate() }) : Fastify();
  const requests: RecordedRequest[] = [];

  function route(request: FastifyRequest): { host: HostKind; cookies: Map<string, string> } {
    const hostName = normalizeHostHeader(request.headers.host);
    const host = classifyHost(hostName, config);
    const cookies = parseCookies(request.headers.cookie);
    const authenticated = host.kind === 'admin' && cookies.get('__Host-admin_session') === ADMIN_SESSION_VALUE;
    requests.push({
      kind: host.kind,
      host: hostName,
      path: request.url,
      cookieHeader: request.headers.cookie,
      secFetchSite: request.headers['sec-fetch-site'],
      referer: request.headers.referer,
      authenticated,
    });
    return { host, cookies };
  }

  app.get('/', (request, reply) => {
    const { host } = route(request);
    return reply.type('text/html').send(`<!doctype html><title>${host.kind}</title><p>${host.kind}</p>`);
  });

  app.get('/whoami', (request, reply) => {
    const { host, cookies } = route(request);
    return reply.send({
      kind: host.kind,
      cookieNames: [...cookies.keys()].toSorted(),
      authenticated: host.kind === 'admin' && cookies.get('__Host-admin_session') === ADMIN_SESSION_VALUE,
      cartValue: cookies.get('__Host-cart') ?? null,
    });
  });

  // Admin session: HttpOnly Strict cookie plus the CSRF cookie (spec §8).
  app.get('/login', (request, reply) => {
    const { host } = route(request);
    if (host.kind !== 'admin') return reply.code(404).send({ error: 'not_found' });
    setCookies(reply, [
      buildSetCookie({ kind: 'session', name: 'admin_session', value: ADMIN_SESSION_VALUE, maxAgeSeconds: 3600 }),
      buildSetCookie({ kind: 'csrf', name: 'admin_csrf', value: 'csrf-token', maxAgeSeconds: 3600 }),
    ]);
    return reply.send({ ok: true });
  });

  // Raw Set-Cookie lines for the §21 probe. Test support only: product code
  // makes cookies through src/kernel/http/cookies.ts and nothing else.
  app.get('/probe', (request, reply) => {
    route(request);
    void reply.header('set-cookie', [...PROBE_COOKIES]);
    return reply.send({ ok: true });
  });

  // A shopper's cart, on a store host only.
  app.get('/cart/add', (request, reply) => {
    const { host } = route(request);
    if (host.kind !== 'store') return reply.code(404).send({ error: 'not_found' });
    setCookies(reply, [buildSetCookie({ kind: 'cart', name: 'cart', value: `cart-${host.subdomain}`, maxAgeSeconds: 3600 })]);
    return reply.send({ ok: true });
  });

  // The checkout session, on the checkout host only.
  app.get('/checkout/start', (request, reply) => {
    const { host } = route(request);
    if (host.kind !== 'checkout') return reply.code(404).send({ error: 'not_found' });
    setCookies(reply, [buildSetCookie({ kind: 'checkout', name: 'checkout_session', value: 'checkout-secret', maxAgeSeconds: 3600 })]);
    return reply.send({ ok: true });
  });

  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('server has no port');

  return {
    scheme: options.scheme,
    port: address.port,
    requests,
    reset: () => {
      requests.length = 0;
    },
    close: () => app.close(),
  };
}
