// Reads the usage out of a pass-through SSE stream without altering it. The
// provider's last data chunk carries `usage` (with `cost` when the relay asked
// for it); chunks are scanned line by line as they pass.
import { usdToMicroUsd } from '../usage/cost.ts';

export interface ReportedUsage {
  readonly costMicroUsd: bigint | undefined;
  readonly providerId: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The usage a provider JSON object (a whole response or one SSE chunk) reports, if it reports one. */
export function usageOf(value: unknown): ReportedUsage | undefined {
  if (!isRecord(value)) return undefined;
  const usage = value['usage'];
  if (!isRecord(usage)) return undefined;
  const id = value['id'];
  return { costMicroUsd: usdToMicroUsd(usage['cost']), providerId: typeof id === 'string' ? id.slice(0, 200) : undefined };
}

export class UsageSniffer {
  private pending = '';
  private readonly decoder = new TextDecoder();
  private found: ReportedUsage | undefined;

  push(chunk: Uint8Array): void {
    this.pending += this.decoder.decode(chunk, { stream: true });
    let newline = this.pending.indexOf('\n');
    while (newline !== -1) {
      this.line(this.pending.slice(0, newline));
      this.pending = this.pending.slice(newline + 1);
      newline = this.pending.indexOf('\n');
    }
  }

  /** What was reported; call once the stream has ended. */
  finish(): ReportedUsage | undefined {
    this.line(this.pending);
    this.pending = '';
    return this.found;
  }

  private line(text: string): void {
    const line = text.trim();
    if (!line.startsWith('data:')) return;
    const data = line.slice('data:'.length).trim();
    if (data === '' || data === '[DONE]') return;
    try {
      const reported = usageOf(JSON.parse(data));
      if (reported !== undefined) this.found = reported;
    } catch {
      // A malformed line is the provider's problem; the stream still passes through untouched.
    }
  }
}
