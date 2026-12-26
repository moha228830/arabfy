// ZTC-12 (the drawing): the signed document's QR (tags 1 to 9, about 530 characters) does not fit the five-tag code's versions, so the encoder
// reaches versions 16 to 20 for it, and only when asked: the default limit of part A's code is unchanged. The matrices below were checked
// module for module against an independent encoder (the Python `qrcode` package, level M, the same mask), and the hash of each is pinned.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encodeQr, qrSvg } from '../../src/modules/tax/index.ts';
import { LARGEST_VERSION } from '../../src/modules/tax/domain/qr-matrix.ts';
import { qrOf } from '../../src/apps/zatca/sign.ts';
import { newSigner, samples, signed } from './fixtures.ts';

const text = (length: number): string => Array.from({ length }, (_, i) => String.fromCharCode(97 + ((i * 7) % 26))).join('');
const hashOf = (value: string): string => createHash('sha256').update(encodeQr(value, LARGEST_VERSION).modules.map((row) => row.map((d) => (d ? '1' : '0')).join('')).join('')).digest('hex');

describe('ZTC-12: the code of a signed document', () => {
  it.each([
    [420, 16, 'b0e1d5b8d86719f418ebe8181d8a37aa8877889e31d93ce443f912b7fd3399a5'],
    [440, 16, '3e56de3ed7ba9e2a0de1c9346fbd41caf60b5423ce4d27ce45b7f371a5b3110d'],
    [500, 17, 'ae8529a41077a053d6f92b6687cfd580247e833966cfeb7b5776ae336afe510d'],
    [515, 18, '2c1561356cb4e8752e737d797bbd1fe1c7d73cda7a3a8ff29dea091daaaa5602'],
    [560, 18, '7e8dfb46cf6c5bae43e3d50ae4a0b494dd1c862cec53256d126205a7e12a890f'],
    [600, 19, 'cf4700a5571387c129a89a301d1ff60b3d406761d5669ea4a24cf41f966008bb'],
    [650, 20, '2132423976fbf111c97798ecce8249303cf8c1a34eaf608b83ba7419dc75e498'],
    [800, 23, '02d9c4d6e47a23938dc0f0e14db6ea2833deb96aac2b4720bab04a9e57e80a87'],
    [1300, 30, 'e121752e81ef11515e18147100acbb5cc351c33617a77a3b29a7b0a8a700fb69'],
  ])('draws %i characters at version %i exactly as the reference encoder does', (length, version, hash) => {
    const m = encodeQr(text(length), LARGEST_VERSION);
    expect(m.version).toBe(version);
    expect(hashOf(text(length))).toBe(hash);
  });

  it('draws the longest code a document can have: a seller name of 255 bytes', () => {
    const qr = qrOf({ sellerName: 'ن'.repeat(127), taxNumber: '399999999900003', issuedAt: new Date('2026-05-14T09:30:15Z'), totalWithTax: '123456789.00', taxTotal: '16106290.04', hash: 'h'.repeat(44), signature: 's'.repeat(96), publicKey: Buffer.alloc(88), certificateSignature: Buffer.alloc(72) });
    expect(qr.length).toBeLessThan(1370);
    expect(qrSvg(qr, 160, LARGEST_VERSION)).toContain('<svg');
  });

  it('draws every signed sample document, and still refuses a long text by default', () => {
    const signer = newSigner();
    for (const doc of samples()) {
      const out = signed(doc, signer);
      expect(out.qr.length).toBeGreaterThan(412);
      expect(() => qrSvg(out.qr)).toThrow(/tax\.qr_too_long/u);
      expect(qrSvg(out.qr, 160, LARGEST_VERSION)).toContain('<svg');
    }
    expect(() => encodeQr('x'.repeat(500))).toThrow(/tax\.qr_too_long/u);
    expect(() => encodeQr('x'.repeat(1500), LARGEST_VERSION + 5)).toThrow(/tax\.qr_too_long/u);
  });
});
