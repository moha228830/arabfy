// The HTTP mail transport (trial deploy). One POST of JSON {from, to, subject, text} with `Authorization: Bearer <key>`: the
// wire format of Sawiha's own sender, so the same provider account works for both. Nothing here names a supplier.
//
// What may leave a trace: a status code or a reason, never an address, a subject, a body or the key. The provider's answer
// is not read (it may echo them); only its status crosses this boundary.
//
// Retries: the outbox (notifications) already retries a failed mail later, so its mailer asks for ONE attempt. The two
// callers with no outbox behind them (the confirmation code, the form notice) ask for two. A retry is made only when the
// request provably did not take: a refused connection, a 429 or a 5xx. A timeout is not retried (the mail may have gone),
// and a 4xx never is (the same request fails the same way).

export interface MailPost {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export type HttpMailPost = (mail: MailPost) => Promise<void>;

export type MailTraceLog = (event: string, fields: Readonly<Record<string, unknown>>) => void;

export interface HttpMailOptions {
  readonly url: string;
  /** The bearer key. A secret: never logged. */
  readonly key: string;
  /** The one mailbox the mail is sent from. */
  readonly from: string;
  readonly timeoutMs?: number;
  /** How many times one mail may be sent in all (default 1). */
  readonly attempts?: number;
  readonly retryDelayMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly log?: MailTraceLog;
}

export const MAIL_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 300;
const ATTEMPTS_MAX = 3;
const SUBJECT_MAX = 200;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/gu;

/** A single ASCII mailbox, never a display name, a list or a header fragment (the rule of Sawiha's sender). */
export function isMailbox(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 254) return false;
  const parts = value.split('@');
  const [local, domain] = parts;
  return (
    parts.length === 2 &&
    local !== undefined &&
    domain !== undefined &&
    local.length <= 64 &&
    /^[A-Za-z0-9_%+-]+(?:\.[A-Za-z0-9_%+-]+)*$/u.test(local) &&
    /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/u.test(domain)
  );
}

/** Whether the text holds a control character (C0, DEL, C1): none belongs in a header value, a URL or a key. */
export function hasControl(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}

/** A subject on one line: a line break would be the start of a second header in any relay that builds MIME from it. */
export function oneLine(subject: string): string {
  return subject.replace(CONTROL, ' ').trim().slice(0, SUBJECT_MAX);
}

class MailFailure extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = 'MailFailure';
    this.retryable = retryable;
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function createHttpMailPost(options: HttpMailOptions): HttpMailPost {
  const call = options.fetchImpl ?? fetch;
  const attempts = Math.min(Math.max(options.attempts ?? 1, 1), ATTEMPTS_MAX);

  async function once(body: string): Promise<void> {
    let response: Response;
    try {
      response = await call(options.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${options.key}` },
        body,
        signal: AbortSignal.timeout(options.timeoutMs ?? MAIL_TIMEOUT_MS),
        redirect: 'error',
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') throw new MailFailure('mail provider timed out', false);
      // A redirect is refused by `redirect: 'error'` (a TypeError too); only a connection that never opened is worth another try.
      const cause: unknown = error instanceof Error ? error.cause : undefined;
      const refused: unknown = typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined;
      const connection = typeof refused === 'string' && ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(refused);
      throw new MailFailure(connection ? 'mail provider unreachable' : 'mail provider request failed', connection);
    }
    try {
      if (!response.ok) throw new MailFailure(`mail provider answered HTTP ${String(response.status)}`, response.status === 429 || response.status >= 500);
    } finally {
      await response.body?.cancel().catch(() => undefined);
    }
  }

  return async (mail) => {
    if (!isMailbox(mail.to)) throw new Error('mail recipient is not a single mailbox');
    const body = JSON.stringify({ from: options.from, to: mail.to, subject: oneLine(mail.subject), text: mail.text });
    for (let attempt = 1; ; attempt += 1) {
      try {
        await once(body);
        return;
      } catch (error) {
        const failure = error instanceof MailFailure ? error : undefined;
        if (failure === undefined || !failure.retryable || attempt >= attempts) throw error;
        options.log?.('mail.http_retry', { attempt, reason: failure.message });
        await sleep(options.retryDelayMs ?? RETRY_DELAY_MS);
      }
    }
  };
}
