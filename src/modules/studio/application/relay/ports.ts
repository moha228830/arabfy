// The relay's seams (spec §12.6): the provider behind it, its configuration, and
// its log. The provider key is NOT here: it belongs to the provider gateway in
// infra, and nothing in application can read it.
import type { CostCaps } from '../../domain/usage.ts';

/** What the relay writes over whatever the request said. */
export interface RelayConfig {
  /** The one model id the relay will ever send (a pinned version id, from configuration). */
  readonly model: string;
  /** Max output tokens, written over `max_tokens` and `max_completion_tokens`. */
  readonly maxOutputTokens: number;
  /** A request whose prompt is estimated above this is refused, whatever it says about itself. */
  readonly maxContextTokens: number;
  /** What a model request counts for while it is pending. */
  readonly estimateMicroUsd: bigint;
  /** Tool definitions with these names are removed before sending (the workshop has no internet; sub-agents multiply requests). */
  readonly deniedTools: readonly string[];
  readonly caps: CostCaps;
}

/** The request the provider receives: only the allowed fields plus what the relay wrote. */
export type ProviderRequestBody = Readonly<Record<string, unknown>>;

export interface ProviderReply {
  readonly status: number;
  /** The raw Retry-After header, when the provider sent one. */
  readonly retryAfter: string | undefined;
  readonly body: AsyncIterable<Uint8Array>;
}

/** The transport failed before an answer: nothing is known about what the provider did. */
export class ProviderTransportError extends Error {
  readonly kind: 'timeout' | 'unavailable';
  constructor(kind: 'timeout' | 'unavailable') {
    super(`provider transport failed: ${kind}`);
    this.name = 'ProviderTransportError';
    this.kind = kind;
  }
}

export interface ProviderGateway {
  /**
   * Sends one request. Resolves with the reply whatever its status; throws
   * ProviderTransportError when there is no reply, and the signal's reason when aborted.
   */
  send(body: ProviderRequestBody, signal: AbortSignal): Promise<ProviderReply>;
}

export type RelayLog = (line: string) => void;

export interface RetryTuning {
  /** Waits between sends; injected in tests so a wait is a value. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly random?: () => number;
}

/** What the build engine (dsh) offers that the relay never forwards. */
export const DEFAULT_DENIED_TOOLS: readonly string[] = ['web_fetch', 'web_search', 'subagent', 'workflow'];
