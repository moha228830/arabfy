// An answer the page can show a person: a status and nobel's sentence. Thrown by
// the adapters, turned into `{ error }` by the http layer. An error that is not
// one of these is not the page's business and goes on to the kernel's handler.
export class Refusal extends Error {
  readonly status: number;
  readonly retryAfterSeconds: number | undefined;

  /** A short code the page reads to decide what to show next (sent as `detail`). */
  readonly detail: string | undefined;

  constructor(status: number, message: string, retryAfterSeconds?: number, detail?: string) {
    super(message);
    this.detail = detail;
    this.name = 'Refusal';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function isRefusal(value: unknown): value is Refusal {
  return value instanceof Refusal;
}
