// The E2B port behind the provider call (spec 18.1, SCL-15): every call that reaches E2B has a deadline and counts toward
// one breaker named `e2b`, and none runs inside a database transaction. The deadlines are E2B's own order of magnitude:
// a sandbox takes seconds to start, a command runs as long as its own deadline says, a file moves in a few seconds.
import type { ProviderCalls, ProviderClient } from '../../../../../kernel/providers/provider-calls.ts';
import type { BoxCreateOptions, BoxRunOptions, E2bBox, E2bSdk } from './port.ts';

const START_MS = 60_000;
const SHORT_MS = 15_000;
const FILE_MS = 60_000;
/** Added to a command's own deadline: the SDK reports that deadline itself, and the call must outlast it. */
const COMMAND_MARGIN_MS = 15_000;

/** Whether an error says E2B is unwell, as opposed to a request that was wrong (a missing file, a bad argument). */
export type E2bFault = (error: unknown) => boolean;

export function guardE2b(sdk: E2bSdk, providers: ProviderCalls, fault: E2bFault = () => true): E2bSdk {
  const within = (timeoutMs: number): ProviderClient => providers.client('e2b', { timeoutMs, countsAsFailure: fault });

  function guardedBox(box: E2bBox): E2bBox {
    return {
      id: box.id,
      trafficToken: box.trafficToken,
      urlFor: (port) => box.urlFor(port),
      run: (command, options: BoxRunOptions) =>
        within(options.deadlineMs + COMMAND_MARGIN_MS).call(() => box.run(command, options), options.signal === undefined ? {} : { signal: options.signal }),
      readFile: (path) => within(FILE_MS).call(() => box.readFile(path)),
      writeFile: (path, bytes) => within(FILE_MS).call(() => box.writeFile(path, bytes)),
      kill: () => within(SHORT_MS).call(() => box.kill()),
    };
  }

  return {
    async create(options: BoxCreateOptions) {
      return guardedBox(await within(START_MS).call(() => sdk.create(options)));
    },
    list: (metadata) => within(SHORT_MS).call(() => sdk.list(metadata)),
    kill: (id) => within(SHORT_MS).call(() => sdk.kill(id)),
  };
}
