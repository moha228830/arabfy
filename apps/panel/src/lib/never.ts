// The end of a switch that names every case: if a case is ever added to the type and not to the switch,
// the call no longer type-checks, and the error says which value was left over.
export function assertNever(value: never): never {
  throw new Error(`unhandled case: ${JSON.stringify(value)}`);
}
