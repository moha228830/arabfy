// The same request, written one way: sorted keys, so a hash of it does not depend on how the caller built the object.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  // Points to redeem are a whole number past what JSON writes by itself.
  if (typeof value === 'bigint') return `"${value.toString()}"`;
  return JSON.stringify(value) ?? 'null';
}
