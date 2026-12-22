// "Enforce, do not trust" (spec §12.6): what the engine may say in a request, and
// what the relay writes over it. Anything outside the lists is refused, not
// ignored, so a request that tries to reach another model, a provider route or a
// transform is a loud error rather than a silent one.
import { failure, type RelayFailure } from './errors.ts';
import type { ProviderRequestBody, RelayConfig } from './ports.ts';

/** Passed to the provider as the engine wrote them. */
const FORWARDED = [
  'messages',
  'stream',
  'temperature',
  'top_p',
  'stop',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'response_format',
  'seed',
  'frequency_penalty',
  'presence_penalty',
] as const;

/**
 * Accepted and then replaced by the relay's own values: an engine that names its
 * model or its limits is not an error, it is simply not obeyed.
 */
const OVERWRITTEN = ['model', 'max_tokens', 'max_completion_tokens', 'stream_options'] as const;

const ALLOWED: ReadonlySet<string> = new Set([...FORWARDED, ...OVERWRITTEN]);

/** A conservative bytes-per-token for Arabic and code mixed: over-counting only refuses early. */
const BYTES_PER_TOKEN = 3;

export interface PreparedRequest {
  readonly stream: boolean;
  readonly body: ProviderRequestBody;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** What a picture the model is shown costs a prompt, whatever its bytes: a screenshot of a page is about this many tokens. */
const TOKENS_PER_PICTURE = 1_500;
/** A string this long made only of base64 characters, or any data: URL of an image, is a picture and not words (look_at_pages shows the model pictures). */
const PICTURE_MIN_CHARS = 4_000;
const BASE64_ONLY = /^[A-Za-z0-9+/=\s]+$/u;

function isPicture(value: string): boolean {
  return value.startsWith('data:image/') || (value.length >= PICTURE_MIN_CHARS && BASE64_ONLY.test(value));
}

export function estimatePromptTokens(body: Record<string, unknown>): number {
  let pictures = 0;
  // A picture's bytes are not words: counting them at bytes-per-token would refuse a job after its second look.
  const text =
    JSON.stringify({ messages: body['messages'], tools: body['tools'] }, (_key, value: unknown) => {
      if (typeof value === 'string' && isPicture(value)) {
        pictures += 1;
        return '';
      }
      return value;
    }) ?? '';
  return Math.ceil(Buffer.byteLength(text, 'utf8') / BYTES_PER_TOKEN) + pictures * TOKENS_PER_PICTURE;
}

export function prepareRequest(raw: unknown, config: RelayConfig): PreparedRequest | RelayFailure {
  if (!isRecord(raw)) return failure('invalid_request', { code: 'body_not_object' });
  for (const field of Object.keys(raw)) {
    if (!ALLOWED.has(field)) return failure('invalid_request', { code: 'field_not_allowed', field });
  }
  const messages = raw['messages'];
  if (!Array.isArray(messages) || messages.length === 0) {
    return failure('invalid_request', { code: 'messages_required', field: 'messages' });
  }
  const streamField = raw['stream'];
  if (streamField !== undefined && typeof streamField !== 'boolean') {
    return failure('invalid_request', { code: 'stream_not_boolean', field: 'stream' });
  }
  const stream = streamField === true;
  if (estimatePromptTokens(raw) > config.maxContextTokens) return failure('context_too_large');

  const forwarded: Record<string, unknown> = {};
  for (const field of FORWARDED) {
    const value = raw[field];
    if (value !== undefined) forwarded[field] = value;
  }
  if (raw['tools'] !== undefined) {
    const tools = filterTools(raw['tools'], raw['tool_choice'], config.deniedTools);
    if (tools === undefined) return failure('invalid_request', { code: 'tools_not_array', field: 'tools' });
    delete forwarded['tools'];
    delete forwarded['tool_choice'];
    if (tools.kept.length > 0) forwarded['tools'] = tools.kept;
    if (tools.kept.length > 0 && tools.toolChoice !== undefined) forwarded['tool_choice'] = tools.toolChoice;
  }
  return {
    stream,
    body: {
      ...forwarded,
      model: config.model,
      max_tokens: outputLimit(raw, config.maxOutputTokens),
      stream,
      // OpenRouter reports the cost of the request in `usage`, in the last chunk when streaming.
      usage: { include: true },
      ...(stream ? { stream_options: { include_usage: true } } : {}),
    },
  };
}

/** The name of a tool definition, in either the OpenAI shape ({function:{name}}) or the flat one ({name}). */
function toolName(tool: unknown): string | undefined {
  if (!isRecord(tool)) return undefined;
  const fn = tool['function'];
  const name = isRecord(fn) ? fn['name'] : tool['name'];
  return typeof name === 'string' ? name : undefined;
}

/** Drops the denied definitions; a tool_choice that names a denied tool goes with it. Undefined when `tools` is not an array. */
function filterTools(
  tools: unknown,
  toolChoice: unknown,
  denied: readonly string[],
): { readonly kept: readonly unknown[]; readonly toolChoice: unknown } | undefined {
  if (!Array.isArray(tools)) return undefined;
  const kept: unknown[] = tools.filter((tool: unknown) => {
    const name = toolName(tool);
    return name === undefined || !denied.includes(name);
  });
  const chosen = toolName(toolChoice);
  return { kept, toolChoice: chosen !== undefined && denied.includes(chosen) ? undefined : toolChoice };
}

/** The smaller of what the engine asked for (a small request, like a title, stays small) and the relay's limit. */
function outputLimit(raw: Record<string, unknown>, configured: number): number {
  let limit = configured;
  for (const field of ['max_tokens', 'max_completion_tokens']) {
    const asked = raw[field];
    if (typeof asked === 'number' && Number.isSafeInteger(asked) && asked > 0 && asked < limit) limit = asked;
  }
  return limit;
}

export function isFailure(value: PreparedRequest | RelayFailure): value is RelayFailure {
  return 'status' in value;
}
