// ZTC-3: the signature verifies with the certificate's public key (checked by node:crypto, not by our own code), the two digests in the
// signed properties are right, and a document changed after it was signed no longer matches its hash.
import { X509Certificate, createHash, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { newSigner, samples, signed } from './fixtures.ts';

const between = (xml: string, open: string, close: string): string => {
  const from = xml.indexOf(open);
  if (from < 0) throw new Error(`no ${open}`);
  return xml.slice(from + open.length, xml.indexOf(close, from));
};

describe('ZTC-3: signing', () => {
  const signer = newSigner();
  const cert = new X509Certificate(Buffer.from(signer.certificate, 'base64'));

  it('signs the hash with the unit key and the signature verifies against the certificate', () => {
    for (const doc of samples()) {
      const out = signed(doc, signer);
      const value = between(out.xml, '<ds:SignatureValue>', '</ds:SignatureValue>');
      expect(verify('sha256', Buffer.from(out.hash, 'base64'), cert.publicKey, Buffer.from(value, 'base64'))).toBe(true);
      // The same signature is not valid for another hash.
      expect(verify('sha256', createHash('sha256').update('another').digest(), cert.publicKey, Buffer.from(value, 'base64'))).toBe(false);
    }
  });

  it('carries the certificate and the two digests of the signed properties as ZATCA computes them', () => {
    const [doc] = samples();
    if (doc === undefined) throw new Error('a sample');
    const out = signed(doc, signer);
    expect(between(out.xml, '<ds:X509Certificate>', '</ds:X509Certificate>')).toBe(signer.certificate);
    // The digest of the certificate is the base64 of the hex text of SHA-256 over the certificate's base64 text.
    const certDigest = Buffer.from(createHash('sha256').update(signer.certificate).digest('hex')).toString('base64');
    expect(between(out.xml, '<xades:CertDigest>', '</xades:CertDigest>')).toContain(`>${certDigest}<`);
    // The digest of the signed properties is taken over the properties exactly as written.
    const props = `<xades:SignedProperties xmlns:xades="http://uri.etsi.org/01903/v1.3.2#"${between(out.xml, '<xades:SignedProperties xmlns:xades="http://uri.etsi.org/01903/v1.3.2#"', '</xades:SignedProperties>')}</xades:SignedProperties>`;
    const propsDigest = Buffer.from(createHash('sha256').update(props).digest('hex')).toString('base64');
    expect(out.xml).toContain(`<ds:DigestValue>${propsDigest}</ds:DigestValue></ds:Reference></ds:SignedInfo>`);
    expect(out.xml).toContain(`<ds:DigestValue>${out.hash}</ds:DigestValue>`);
    expect(between(out.xml, '<xades:SigningTime>', '</xades:SigningTime>')).toBe('2026-05-14T09:30:15Z');
  });

  it('breaks the hash when one figure is changed after signing', () => {
    const [doc] = samples();
    if (doc === undefined) throw new Error('a sample');
    const out = signed(doc, signer);
    const tampered = out.xml.replace('<cbc:PayableAmount currencyID="SAR">', '<cbc:PayableAmount currencyID="SAR">1');
    expect(tampered).not.toBe(out.xml);
    const canonical = tampered
      .replace(/^<\?xml[^>]*\?>/u, '')
      .replace(/<ext:UBLExtensions>.*?<\/ext:UBLExtensions>/su, '')
      .replace(/<cac:AdditionalDocumentReference><cbc:ID>QR<\/cbc:ID>.*?<\/cac:AdditionalDocumentReference>/su, '')
      .replace(/<cac:Signature>.*?<\/cac:Signature>/su, '');
    expect(createHash('sha256').update(canonical).digest('base64')).not.toBe(out.hash);
  });

  it('signs two units with two keys, and each signature verifies only under its own certificate', () => {
    const other = newSigner();
    const [doc] = samples();
    if (doc === undefined) throw new Error('a sample');
    const out = signed(doc, other);
    const value = Buffer.from(between(out.xml, '<ds:SignatureValue>', '</ds:SignatureValue>'), 'base64');
    expect(verify('sha256', Buffer.from(out.hash, 'base64'), cert.publicKey, value)).toBe(false);
  });
});
