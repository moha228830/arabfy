// One JSON line on stdout: what a log shipper reads. Never a token, a body or a customer's data: every field passes
// through the kernel's redaction first (spec 17, SEC-1), so a call site that hands over too much still writes nothing personal.
import { redactFields } from '../kernel/redact.ts';

export function logLine(event: string, fields: Readonly<Record<string, unknown>>): void {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), event, ...redactFields(fields) })}\n`);
}
