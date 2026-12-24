// Which addresses the platform never connects to on someone else's behalf
// (spec 17, SEC-5, threat G-27). Pure: text in, the reason out. The fetch guard
// asks it about every address a name resolves to and every address literal in a
// url; a name is refused whole when any one of its answers is in here.
//
// Refused: loopback, private, link-local, carrier-grade NAT (100.64/10),
// multicast, the unspecified address, everything reserved for documentation or
// transition, IPv4-mapped IPv6 (public or not: no legitimate host is named that
// way) and the cloud metadata addresses of the big providers.
import { isIP } from 'node:net';

export type BlockedReason = 'loopback' | 'private' | 'link_local' | 'cgnat' | 'multicast' | 'unspecified' | 'mapped' | 'metadata' | 'reserved';

const METADATA_V4: ReadonlySet<string> = new Set(['169.254.169.254', '169.254.170.2', '168.63.129.16', '100.100.100.200']);

function v4Reason(octets: readonly number[]): BlockedReason | undefined {
  const [a = 0, b = 0, c = 0] = octets;
  if (METADATA_V4.has(octets.join('.'))) return 'metadata';
  if (a === 0) return 'unspecified';
  if (a === 10) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'cgnat';
  if (a === 127) return 'loopback';
  if (a === 169 && b === 254) return 'link_local';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return 'reserved';
  if (a === 192 && b === 88 && c === 99) return 'reserved';
  if (a === 198 && (b === 18 || b === 19)) return 'reserved';
  if (a === 198 && b === 51 && c === 100) return 'reserved';
  if (a === 203 && b === 0 && c === 113) return 'reserved';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  return undefined;
}

/** Eight 16-bit groups of an IPv6 address, or undefined when the text is not one. */
function groupsOf(address: string): number[] | undefined {
  let text = address;
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/u.exec(text);
  if (dotted !== null) {
    const parts = dotted.slice(1, 5).map(Number);
    if (parts.some((p) => p > 255)) return undefined;
    const [a = 0, b = 0, c = 0, d = 0] = parts;
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const head = halves[0] === '' ? [] : (halves[0] ?? '').split(':');
  const tail = halves.length === 2 ? (halves[1] === '' ? [] : (halves[1] ?? '').split(':')) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const all = [...head, ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => '0'), ...tail];
  const groups = all.map((g) => (/^[0-9a-f]{1,4}$/u.test(g) ? Number.parseInt(g, 16) : Number.NaN));
  return groups.length === 8 && groups.every((g) => !Number.isNaN(g)) ? groups : undefined;
}

function v6Reason(groups: readonly number[]): BlockedReason | undefined {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  if (g0 === 0xfd00 && g1 === 0xec2 && g7 === 0x254 && groups.slice(2, 7).every((g) => g === 0)) return 'metadata';
  if (g0 === 0xfd20 && g1 === 0xce && g7 === 0x254 && groups.slice(2, 7).every((g) => g === 0)) return 'metadata';
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0) {
    if (g7 === 0) return 'unspecified';
    if (g7 === 1) return 'loopback';
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return 'mapped';
  if (g0 >> 8 === 0) return 'reserved'; // 0::/8: compatible addresses and what the unspecified block holds
  if (g0 === 0x64 && g1 === 0xff9b) return 'reserved'; // NAT64 carries an IPv4 address inside
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return 'reserved'; // discard
  if (g0 === 0x2001 && (g1 <= 0x1ff || g1 === 0xdb8)) return 'reserved'; // protocol assignments, Teredo, benchmarking, documentation
  if (g0 === 0x2002) return 'reserved'; // 6to4 carries an IPv4 address inside
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return 'reserved'; // documentation
  if (g0 === 0x5f00) return 'reserved'; // segment routing
  if ((g0 & 0xfe00) === 0xfc00) return 'private';
  if ((g0 & 0xffc0) === 0xfe80) return 'link_local';
  if ((g0 & 0xffc0) === 0xfec0) return 'private';
  if ((g0 & 0xff00) === 0xff00) return 'multicast';
  // 2000::/3 is the only block handed out as ordinary public addresses; anything else is unassigned.
  return (g0 & 0xe000) === 0x2000 ? undefined : 'reserved';
}

/**
 * Why the platform never connects to this address, or undefined when it is an
 * ordinary public one. Text that is not an address at all is refused too.
 */
export function addressProblem(address: string): BlockedReason | undefined {
  const text = address.trim().toLowerCase();
  if (text.includes('%')) return 'reserved'; // a zone names an interface: never a public host
  const family = isIP(text);
  if (family === 4) return v4Reason(text.split('.').map(Number));
  if (family === 6) {
    const groups = groupsOf(text);
    if (groups === undefined) return 'reserved';
    return v6Reason(groups);
  }
  return 'reserved';
}
