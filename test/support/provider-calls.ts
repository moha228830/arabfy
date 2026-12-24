// The one set of provider calls a test hands to what main.ts would hand it: no metrics, no log, a breaker of its own.
import { createProviderCalls, type ProviderCalls } from '../../src/kernel/providers/provider-calls.ts';

export function testProviders(): ProviderCalls {
  return createProviderCalls();
}
