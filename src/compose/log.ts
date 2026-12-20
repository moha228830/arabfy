// One JSON line on stdout: what a log shipper reads. Never a token, a body or a customer's data.
export function logLine(event: string, fields: Readonly<Record<string, unknown>>): void {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`);
}
