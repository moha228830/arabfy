// Doubles for the fetch guard's two seams: the DNS resolver and the one-hop
// transport. Nothing here touches the network.
import type { Hop, HopResponse, Resolver, Transport } from '../../src/kernel/http/fetch-guard.ts';

export interface StubResolver {
  readonly resolve: Resolver;
  /** Hostnames asked, in order. */
  readonly asked: string[];
}

/** A name's answers: always the same list, or a different list on each call (a rebinding name). */
export type ResolverEntry = readonly string[] | { readonly answers: readonly (readonly string[])[] };
export type ResolverTable = Readonly<Record<string, ResolverEntry>>;

export function stubResolver(table: ResolverTable): StubResolver {
  const asked: string[] = [];
  const calls = new Map<string, number>();
  return {
    asked,
    resolve(hostname) {
      asked.push(hostname);
      const entry = table[hostname];
      if (entry === undefined) return Promise.reject(new Error('NXDOMAIN'));
      const n = calls.get(hostname) ?? 0;
      calls.set(hostname, n + 1);
      if ('answers' in entry) return Promise.resolve(entry.answers[Math.min(n, entry.answers.length - 1)] ?? []);
      return Promise.resolve(entry);
    },
  };
}

export interface ScriptedAnswer {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly chunks?: readonly Uint8Array[];
  /** Never answers until the signal aborts. */
  readonly hang?: boolean;
}

export interface ScriptedTransport {
  readonly transport: Transport;
  /** Every hop the guard asked the transport to make. */
  readonly hops: Hop[];
  /** How many body chunks the guard pulled, per url. */
  readonly pulled: Map<string, number>;
  readonly closed: string[];
}

export function redirect(to: string, status = 302): ScriptedAnswer {
  return { status, headers: { location: to } };
}

export function ok(body: Uint8Array | string, type = 'image/png', extra: Readonly<Record<string, string>> = {}): ScriptedAnswer {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  return { status: 200, headers: { 'content-type': type, ...extra }, chunks: [bytes] };
}

export function scriptedTransport(answers: Readonly<Record<string, ScriptedAnswer>>): ScriptedTransport {
  const hops: Hop[] = [];
  const pulled = new Map<string, number>();
  const closed: string[] = [];
  const transport: Transport = (hop) => {
    hops.push(hop);
    const href = hop.url.href;
    const answer = answers[href];
    if (answer === undefined) return Promise.reject(new Error(`unscripted ${href}`));
    if (answer.hang === true) {
      return new Promise<HopResponse>((_resolve, reject) => {
        hop.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }
    async function* body(): AsyncGenerator<Uint8Array> {
      for (const chunk of answer?.chunks ?? []) {
        pulled.set(href, (pulled.get(href) ?? 0) + 1);
        await Promise.resolve();
        yield chunk;
      }
    }
    return Promise.resolve({
      status: answer.status ?? 200,
      headers: { ...answer.headers },
      body: body(),
      close: () => {
        closed.push(href);
      },
    });
  };
  return { transport, hops, pulled, closed };
}
