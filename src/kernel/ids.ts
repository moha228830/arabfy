// UUIDv7 (RFC 9562): 48-bit unix-ms timestamp, version 7, then a 12-bit
// counter in rand_a (RFC §6.2 method 1) and 62 random bits. The counter makes
// ids strictly increasing even inside one millisecond or if the clock steps
// back, so primary-key inserts stay append-only in the index.
import { randomBytes } from 'node:crypto';
import { systemClock, type Clock } from './clock.ts';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COUNTER_MAX = 0xfff;

export function isUuidV7(value: string): boolean {
  return UUID_V7.test(value);
}

export function uuidV7Timestamp(id: string): number {
  if (!isUuidV7(id)) throw new RangeError('not a UUIDv7');
  return Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);
}

function hex(bytes: Uint8Array): string {
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function createUuidV7Generator(
  clock: Clock,
  random: (size: number) => Uint8Array = randomBytes,
): () => string {
  let lastMs = -1;
  let counter = 0;

  // Start a fresh counter with its top bit clear, leaving room to count up.
  function reseed(): void {
    const seed = random(2);
    counter = (((seed[0] ?? 0) << 8) | (seed[1] ?? 0)) & 0x7ff;
  }

  return () => {
    const now = clock.now().getTime();
    if (now > lastMs) {
      lastMs = now;
      reseed();
    } else {
      // Same millisecond or a clock that went backwards: keep the last time.
      counter += 1;
      if (counter > COUNTER_MAX) {
        lastMs += 1;
        reseed();
      }
    }
    const bytes = new Uint8Array(16);
    bytes.set(random(16));
    let ms = lastMs;
    for (let i = 5; i >= 0; i--) {
      bytes[i] = ms % 256;
      ms = Math.floor(ms / 256);
    }
    bytes[6] = 0x70 | (counter >> 8);
    bytes[7] = counter & 0xff;
    bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
    return hex(bytes);
  };
}

const defaultGenerator = createUuidV7Generator(systemClock);

export function newId(): string {
  return defaultGenerator();
}
