// ZTC-5: the phase-2 QR has tags 1 to 9 and decodes back to the document's own seller, number, time, total, tax, hash, signature, key and
// the certificate authority's signature.
import { X509Certificate, createHash, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readQr } from '../../src/apps/zatca/sign.ts';
import { newSigner, samples, signed, SELLER } from './fixtures.ts';

describe('ZTC-5: the phase-2 QR', () => {
  const signer = newSigner();
  const cert = new X509Certificate(Buffer.from(signer.certificate, 'base64'));

  it('holds the nine tags and decodes back to the document', () => {
    const [doc] = samples();
    if (doc === undefined) throw new Error('a sample');
    const out = signed(doc, signer);
    const tags = readQr(out.qr);
    expect([...tags.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(tags.get(1)).toBe(SELLER.nameAr);
    expect(tags.get(2)).toBe(SELLER.taxNumber);
    expect(tags.get(3)).toBe('2026-05-14T09:30:15Z');
    expect(tags.get(4)).toBe(`${(BigInt(doc.invoice.totalMinor) / 100n).toString()}.${(BigInt(doc.invoice.totalMinor) % 100n).toString().padStart(2, '0')}`);
    expect(tags.get(5)).toBe(`${(BigInt(doc.invoice.taxMinor) / 100n).toString()}.${(BigInt(doc.invoice.taxMinor) % 100n).toString().padStart(2, '0')}`);
    expect(tags.get(6)).toBe(out.hash);
  });

  it('puts the unit key and the authority signature in tags 8 and 9 as bytes', () => {
    const [doc] = samples();
    if (doc === undefined) throw new Error('a sample');
    const out = signed(doc, signer);
    const tags = readQr(out.qr);
    expect(Buffer.from(tags.get(8) ?? '', 'hex').equals(cert.publicKey.export({ type: 'spki', format: 'der' }))).toBe(true);
    // Tag 9 is the signature the authority made over the certificate: the certificate's own last bytes, and it verifies under the authority's key.
    const authority = new X509Certificate(signer.authority);
    expect(cert.verify(authority.publicKey)).toBe(true);
    expect(cert.raw.toString('hex').endsWith(tags.get(9) ?? 'missing')).toBe(true);
  });

  it('puts the signature of tag 7 where it verifies against the hash of tag 6', () => {
    const [doc] = samples();
    if (doc === undefined) throw new Error('a sample');
    const out = signed(doc, signer);
    const raw = Buffer.from(out.qr, 'base64');
    const text = (tag: number): string => {
      for (let at = 0; at < raw.length; ) {
        const length = raw[at + 1] ?? 0;
        if (raw[at] === tag) return raw.subarray(at + 2, at + 2 + length).toString('utf8');
        at += 2 + length;
      }
      throw new Error(`no tag ${String(tag)}`);
    };
    expect(text(6)).toBe(out.hash);
    expect(verify('sha256', Buffer.from(text(6), 'base64'), cert.publicKey, Buffer.from(text(7), 'base64'))).toBe(true);
    expect(createHash('sha256').update('x').digest().length).toBe(32);
  });

  it('keeps the totals as text with two decimals', () => {
    for (const doc of samples()) {
      const tags = readQr(signed(doc, signer).qr);
      expect(tags.get(4)).toMatch(/^\d+\.\d{2}$/u);
      expect(tags.get(5)).toMatch(/^\d+\.\d{2}$/u);
    }
  });
});
