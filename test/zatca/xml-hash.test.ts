// ZTC-2: the hash of a fixed document has a known value; the bytes the hash covers are the canonical ones (the document without its
// extensions, its QR and its signature placeholder); and the first previous hash is the value ZATCA's own samples start from.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { INITIAL_PIH } from '../../src/apps/zatca/sign.ts';
import { canonicalText, xmlPieces } from '../../src/apps/zatca/xml.ts';
import { newSigner, samples, signed } from './fixtures.ts';

const KNOWN_HASH = 'YTD+EYbA5JvezcvizYrzIVM2crurDQrXgKdW+qciK3w=';

/** What ZATCA hashes: the document with the extensions, the QR reference and the signature element taken out. */
function canonicalOf(xml: string): string {
  return xml
    .replace(/^<\?xml[^>]*\?>/u, '')
    .replace(/<ext:UBLExtensions>.*?<\/ext:UBLExtensions>/su, '')
    .replace(/<cac:AdditionalDocumentReference><cbc:ID>QR<\/cbc:ID>.*?<\/cac:AdditionalDocumentReference>/su, '')
    .replace(/<cac:Signature>.*?<\/cac:Signature>/su, '');
}

describe('ZTC-2: the hash and the first previous hash', () => {
  it('starts the chain from the published value: base64 of the hex text of SHA-256 of "0"', () => {
    expect(INITIAL_PIH).toBe('NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==');
    expect(Buffer.from(INITIAL_PIH, 'base64').toString()).toBe(createHash('sha256').update('0').digest('hex'));
  });

  it('gives a fixed document one known hash', () => {
    const [invoice] = samples();
    if (invoice === undefined) throw new Error('a sample');
    const text = canonicalText(xmlPieces(invoice));
    expect(createHash('sha256').update(text).digest('base64')).toBe(KNOWN_HASH);
  });

  it('hashes exactly the canonical bytes of the XML it keeps', () => {
    const signer = newSigner();
    for (const doc of samples()) {
      const out = signed(doc, signer);
      expect(canonicalOf(out.xml)).toBe(canonicalText(xmlPieces(doc)));
      expect(createHash('sha256').update(canonicalOf(out.xml)).digest('base64')).toBe(out.hash);
    }
  });

  it('changes with the counter, the previous hash and any one figure', () => {
    const [invoice] = samples();
    if (invoice === undefined) throw new Error('a sample');
    const hashOf = (d: typeof invoice): string => createHash('sha256').update(canonicalText(xmlPieces(d))).digest('base64');
    const base = hashOf(invoice);
    expect(hashOf({ ...invoice, icv: invoice.icv + 1n })).not.toBe(base);
    expect(hashOf({ ...invoice, pih: Buffer.from('x').toString('base64') })).not.toBe(base);
    expect(hashOf({ ...invoice, uuid: '00000000-0000-4000-8000-0000000000ff' })).not.toBe(base);
  });
});
