// TRUST_PROXY (spec 12.3, docs/design/panel-routes.md): which connections may say
// who the real client is. Behind a reverse proxy every request arrives from the
// proxy's address, so without this every client shares one attempt budget; with
// it open to everybody a client picks its own address and has no budget at all.
// So the only accepted value is a LIST of proxy addresses or networks, and a
// network that holds every address is refused.
import { isIP } from 'node:net';

const MAX_PREFIX = { 4: 32, 6: 128 } as const;

function invalid(entry: string, why: string): Error {
  return new Error(`TRUST_PROXY: ${JSON.stringify(entry)} ${why}`);
}

function checkEntry(entry: string): string {
  const [address = '', prefix, ...rest] = entry.split('/');
  const family = isIP(address);
  if (rest.length > 0 || (family !== 4 && family !== 6)) throw invalid(entry, 'is not an IPv4 or IPv6 address or CIDR');
  if (prefix === undefined) return entry;
  if (!/^[0-9]{1,3}$/u.test(prefix)) throw invalid(entry, 'has a prefix that is not a number');
  const bits = Number(prefix);
  if (bits > MAX_PREFIX[family]) throw invalid(entry, `has a prefix over ${String(MAX_PREFIX[family])}`);
  if (bits === 0) throw invalid(entry, 'trusts every address, which lets any client choose its own');
  return entry;
}

/** The proxies named by the setting, or undefined when it is off (unset, empty or "off"). */
export function parseTrustProxy(raw: string | undefined): readonly string[] | undefined {
  const text = raw?.trim() ?? '';
  if (text === '' || text.toLowerCase() === 'off') return undefined;
  return text.split(',').map((part) => checkEntry(part.trim()));
}
