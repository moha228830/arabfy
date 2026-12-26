// INV-4: the Saudi simplified-invoice QR: the TLV record against a known vector, the byte length of an Arabic seller name, the
// fields read back, and the drawn code read back from its modules (format bits, mask, placement, Reed-Solomon check bytes).
import { describe, expect, it } from 'vitest';
import { decimalText, encodeQr, qrPayload, qrSvg, readPayload, tlvBytes } from '../../src/modules/tax/index.ts';
import { checkBytes, codewordsOf, dataOrder, layoutOf, maskTest } from '../../src/modules/tax/domain/qr-matrix.ts';

// The sample every ZATCA guide uses: seller, VAT number, time, total with VAT, VAT.
const SAMPLE = { sellerName: 'Bobs Records', taxNumber: '310122393500003', issuedAt: new Date('2022-04-25T15:30:00Z'), totalWithTax: '1000.00', taxTotal: '150.00' };
const SAMPLE_BASE64 = 'AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA==';

describe('INV-4: the TLV record', () => {
  it('matches the known vector byte for byte', () => {
    expect(qrPayload(SAMPLE)).toBe(SAMPLE_BASE64);
  });

  it('counts an Arabic seller name in UTF-8 bytes, not characters', () => {
    const name = 'مؤسسة النور للتجارة';
    const bytes = tlvBytes({ ...SAMPLE, sellerName: name });
    expect(bytes[0]).toBe(1);
    expect(bytes[1]).toBe(Buffer.byteLength(name, 'utf8'));
    expect(Buffer.byteLength(name, 'utf8')).toBeGreaterThan(name.length);
    expect(readPayload(qrPayload({ ...SAMPLE, sellerName: name })).get(1)).toBe(name);
  });

  it('decodes back to the five fields', () => {
    const fields = readPayload(SAMPLE_BASE64);
    expect([...fields.entries()]).toEqual([[1, 'Bobs Records'], [2, '310122393500003'], [3, '2022-04-25T15:30:00Z'], [4, '1000.00'], [5, '150.00']]);
  });

  it('writes an amount from minor units with two decimals', () => {
    expect([decimalText(0n), decimalText(5n), decimalText(115n), decimalText(100000n), decimalText(-250n)]).toEqual(['0.00', '0.05', '1.15', '1000.00', '-2.50']);
  });

  it('refuses a field longer than one length byte', () => {
    expect(() => tlvBytes({ ...SAMPLE, sellerName: 'ا'.repeat(200) })).toThrow(/tax\.qr_field_too_long/u);
  });
});

/** Reads a drawn code back with its own function-pattern knowledge: the format bits, the mask, the placement, the check bytes. */
function readBack(text: string): { readonly text: string; readonly mask: number } {
  const m = encodeQr(text);
  const n = m.size;
  const dark = (x: number, y: number): boolean => m.modules[y]?.[x] ?? false;
  // The format information, copy one: along the top-left finder.
  let format = 0;
  const first: [number, number][] = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  first.forEach(([x, y], i) => {
    if (dark(x, y)) format |= 1 << i;
  });
  // Copy two must agree.
  let second = 0;
  for (let i = 0; i < 8; i += 1) if (dark(n - 1 - i, 8)) second |= 1 << i;
  for (let i = 8; i < 15; i += 1) if (dark(8, n - 15 + i)) second |= 1 << i;
  expect(second).toBe(format);
  const data = (format ^ 0x5412) >>> 10;
  expect(data >>> 3).toBe(0); // level M
  const mask = data & 7;
  expect(mask).toBe(m.mask);
  const order = dataOrder(m.version);
  const bits = order.map(([x, y]) => dark(x, y) !== maskTest(mask, x, y));
  const words: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) words.push(bits.slice(i, i + 8).reduce((acc, b) => (acc << 1) | (b ? 1 : 0), 0));
  // The words are exactly what the encoder's codewords are, and each block's check bytes verify.
  expect(words).toEqual(codewordsOf(Buffer.from(text, 'utf8'), m.version));
  // Take the blocks apart again (the data bytes were dealt one to each block in turn), and check each block's check bytes.
  const { blocks, degree, raw } = layoutOf(m.version);
  const short = blocks - (raw % blocks);
  const dataLength = Math.floor(raw / blocks) - degree;
  const pieces: number[][] = Array.from({ length: blocks }, () => []);
  let cursor = 0;
  for (let i = 0; i <= dataLength; i += 1) for (let j = 0; j < blocks; j += 1) if (i < dataLength || j >= short) pieces[j]?.push(words[cursor++] ?? 0);
  const checks: number[][] = Array.from({ length: blocks }, () => []);
  for (let i = 0; i < degree; i += 1) for (let j = 0; j < blocks; j += 1) checks[j]?.push(words[cursor++] ?? 0);
  pieces.forEach((piece, j) => expect(checkBytes(piece, degree)).toEqual(checks[j]));
  const contiguous = pieces.flat();
  // Byte mode: 0100, then the count, then the bytes.
  const stream = contiguous.flatMap((w) => Array.from({ length: 8 }, (_, k) => (w >>> (7 - k)) & 1));
  const take = (from: number, length: number): number => stream.slice(from, from + length).reduce((acc, b) => (acc << 1) | b, 0);
  expect(take(0, 4)).toBe(0b0100);
  const countBits = m.version < 10 ? 8 : 16;
  const count = take(4, countBits);
  const out = Buffer.from(Array.from({ length: count }, (_, k) => take(4 + countBits + k * 8, 8)));
  return { text: out.toString('utf8'), mask };
}

describe('INV-4: the drawn code', () => {
  it('reads back the text it was made from, for a short, a long and an Arabic payload', () => {
    const arabic = qrPayload({ ...SAMPLE, sellerName: 'مؤسسة النور للتجارة والمقاولات العامة' });
    for (const text of ['A', SAMPLE_BASE64, arabic, 'x'.repeat(300)]) expect(readBack(text).text).toBe(text);
    expect(encodeQr(arabic).version).toBeGreaterThanOrEqual(5);
  });

  it('puts the three finder patterns in the corners and the timing line between them', () => {
    const m = encodeQr(SAMPLE_BASE64);
    const n = m.size;
    const at = (x: number, y: number): boolean => m.modules[y]?.[x] ?? false;
    for (const [ox, oy] of [[0, 0], [n - 7, 0], [0, n - 7]] as const) {
      for (let d = 0; d < 7; d += 1) {
        expect([at(ox + d, oy), at(ox + d, oy + 6), at(ox, oy + d), at(ox + 6, oy + d)]).toEqual([true, true, true, true]);
      }
      expect(at(ox + 3, oy + 3)).toBe(true);
      expect(at(ox + 1, oy + 1)).toBe(false);
    }
    for (let i = 8; i < n - 8; i += 1) expect(at(i, 6)).toBe(i % 2 === 0);
    expect(at(8, n - 8)).toBe(true);
  });

  it('Reed-Solomon check bytes: a codeword divides cleanly (the check of data plus its check bytes is zero)', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    const check = checkBytes(data, 10);
    expect(check).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]); // the version 1 example of ISO 18004 (HELLO WORLD, level M)
    expect(checkBytes([...data, ...check], 10).every((b) => b === 0)).toBe(true);
  });

  it('draws as one svg with a quiet zone and no outside reference', () => {
    const svg = qrSvg(SAMPLE_BASE64, 120);
    expect(svg.startsWith('<svg ')).toBe(true);
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/u);
    expect(svg).toContain('width="120"');
  });

  it('refuses a text too long for the largest version it draws', () => {
    expect(() => encodeQr('x'.repeat(500))).toThrow(/tax\.qr_too_long/u);
  });
});
