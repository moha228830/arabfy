// Signing one document (spec 18.9, ZTC-2, ZTC-3, ZTC-5): the hash of its canonical form, the ECDSA signature over that hash, the XAdES block
// ZATCA reads (the enveloped signature inside the document's own extensions), and the phase-2 QR with its nine tags. Pure: no clock, no
// network, no disk. The key and the certificate are given; the signing time is given.
//
// ZATCA's own rules, as its technical guideline and security standard give them:
//   hash          SHA-256 of the canonical form without the extensions, the QR reference and the signature placeholder, base64
//   signature     ECDSA over the hash bytes with SHA-256 (the signature DER encoded), base64
//   digests       the signed properties' and the certificate's digests are the base64 of the HEX text of the SHA-256
//   QR            tags 1-5 as phase 1; 6 the hash, 7 the signature (both as the base64 text); 8 the public key; 9 the CA's signature of the certificate
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { decimalText } from '../../modules/tax/index.ts';
import type { DocumentToSign, SignedDocument } from '../../modules/einvoice/index.ts';
import { readCertificate } from './der.ts';
import { canonicalText, el, esc, ROOT_CLOSE, ROOT_OPEN, xmlPieces } from './xml.ts';

/** The first PIH of every chain: ZATCA's published start, the base64 of the hex text of SHA-256("0"). */
export const INITIAL_PIH = Buffer.from(createHash('sha256').update('0').digest('hex')).toString('base64');

const DS = 'http://www.w3.org/2000/09/xmldsig#';
const XADES = 'http://uri.etsi.org/01903/v1.3.2#';
const SHA256_URI = 'http://www.w3.org/2001/04/xmlenc#sha256';

const sha256 = (data: string | Uint8Array): Buffer => createHash('sha256').update(data).digest();
const hexBase64 = (data: string | Uint8Array): string => Buffer.from(sha256(data).toString('hex')).toString('base64');

function field(tag: number, value: Uint8Array): Buffer {
  if (value.length > 255) throw new RangeError('a QR field is at most 255 bytes');
  return Buffer.concat([Buffer.from([tag, value.length]), value]);
}

export interface QrNine {
  readonly sellerName: string;
  readonly taxNumber: string;
  readonly issuedAt: Date;
  readonly totalWithTax: string;
  readonly taxTotal: string;
  readonly hash: string;
  readonly signature: string;
  readonly publicKey: Buffer;
  readonly certificateSignature: Buffer;
}

const text = (s: string): Buffer => Buffer.from(s, 'utf8');

export function qrOf(q: QrNine): string {
  return Buffer.concat([
    field(1, text(q.sellerName)),
    field(2, text(q.taxNumber)),
    field(3, text(q.issuedAt.toISOString().replace(/\.\d{3}Z$/u, 'Z'))),
    field(4, text(q.totalWithTax)),
    field(5, text(q.taxTotal)),
    field(6, text(q.hash)),
    field(7, text(q.signature)),
    field(8, q.publicKey),
    field(9, q.certificateSignature),
  ]).toString('base64');
}

/** The nine tags of a QR back out of its base64 (the text ones as text, the two keys as hex). */
export function readQr(payload: string): ReadonlyMap<number, string> {
  const bytes = Buffer.from(payload, 'base64');
  const out = new Map<number, string>();
  for (let at = 0; at + 2 <= bytes.length; ) {
    const tag = bytes[at] ?? 0;
    const length = bytes[at + 1] ?? 0;
    const value = bytes.subarray(at + 2, at + 2 + length);
    out.set(tag, tag >= 8 ? value.toString('hex') : value.toString('utf8'));
    at += 2 + length;
  }
  return out;
}

/** The signed properties, in the exclusive canonical form their digest is taken over (and the form they are written in). */
const ds = (name: string, content: string, extra = ''): string => `<ds:${name} xmlns:ds="${DS}"${extra}>${esc(content)}</ds:${name}>`;

function signedProperties(time: string, certDigest: string, issuer: string, serial: string): string {
  return (
    `<xades:SignedProperties xmlns:xades="${XADES}" Id="xadesSignedProperties"><xades:SignedSignatureProperties><xades:SigningTime>${time}</xades:SigningTime>` +
    `<xades:SigningCertificate><xades:Cert><xades:CertDigest>${ds('DigestMethod', '', ` Algorithm="${SHA256_URI}"`)}${ds('DigestValue', certDigest)}</xades:CertDigest>` +
    `<xades:IssuerSerial>${ds('X509IssuerName', issuer)}${ds('X509SerialNumber', serial)}</xades:IssuerSerial></xades:Cert></xades:SigningCertificate></xades:SignedSignatureProperties></xades:SignedProperties>`
  );
}

export interface SigningInput {
  readonly doc: DocumentToSign;
  /** The unit's private key, PKCS#8 text. */
  readonly privateKeyPem: string;
  /** The certificate as ZATCA hands it over: the base64 of its DER, as text. */
  readonly certificate: string;
  readonly signedAt: Date;
}

const transform = (xpath: string): string => `<ds:Transform Algorithm="http://www.w3.org/TR/1999/REC-xpath-19991116"><ds:XPath>${xpath}</ds:XPath></ds:Transform>`;

function extensions(signatureValue: string, invoiceDigest: string, propsDigest: string, certificate: string, props: string): string {
  const signedInfo =
    `<ds:SignedInfo><ds:CanonicalizationMethod Algorithm="http://www.w3.org/2006/12/xml-c14n11"></ds:CanonicalizationMethod><ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256"></ds:SignatureMethod>` +
    `<ds:Reference Id="invoiceSignedData" URI=""><ds:Transforms>${transform('not(//ancestor-or-self::ext:UBLExtensions)')}${transform('not(//ancestor-or-self::cac:Signature)')}${transform("not(//ancestor-or-self::cac:AdditionalDocumentReference[cbc:ID='QR'])")}<ds:Transform Algorithm="http://www.w3.org/2006/12/xml-c14n11"></ds:Transform></ds:Transforms>` +
    `<ds:DigestMethod Algorithm="${SHA256_URI}"></ds:DigestMethod><ds:DigestValue>${invoiceDigest}</ds:DigestValue></ds:Reference>` +
    `<ds:Reference Type="http://www.w3.org/2000/09/xmldsig#SignatureProperties" URI="#xadesSignedProperties"><ds:DigestMethod Algorithm="${SHA256_URI}"></ds:DigestMethod><ds:DigestValue>${propsDigest}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;
  return (
    '<ext:UBLExtensions><ext:UBLExtension><ext:ExtensionURI>urn:oasis:names:specification:ubl:dsig:enveloped:xades</ext:ExtensionURI><ext:ExtensionContent>' +
    '<sig:UBLDocumentSignatures xmlns:sac="urn:oasis:names:specification:ubl:schema:xsd:SignatureAggregateComponents-2" xmlns:sbc="urn:oasis:names:specification:ubl:schema:xsd:SignatureBasicComponents-2" xmlns:sig="urn:oasis:names:specification:ubl:schema:xsd:CommonSignatureComponents-2">' +
    `<sac:SignatureInformation><cbc:ID>urn:oasis:names:specification:ubl:signature:1</cbc:ID><sbc:ReferencedSignatureID>urn:oasis:names:specification:ubl:signature:Invoice</sbc:ReferencedSignatureID>` +
    `<ds:Signature xmlns:ds="${DS}" Id="signature">${signedInfo}<ds:SignatureValue>${signatureValue}</ds:SignatureValue><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certificate}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>` +
    `<ds:Object><xades:QualifyingProperties xmlns:xades="${XADES}" Target="signature">${props}</xades:QualifyingProperties></ds:Object></ds:Signature></sac:SignatureInformation></sig:UBLDocumentSignatures></ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>`
  );
}

export function signDocument(input: SigningInput): SignedDocument {
  const { doc } = input;
  const pieces = xmlPieces(doc);
  const hashBytes = sha256(canonicalText(pieces));
  const hash = hashBytes.toString('base64');
  const certificate = readCertificate(Buffer.from(input.certificate, 'base64'));
  const signature = sign('sha256', hashBytes, createPrivateKey(input.privateKeyPem)).toString('base64');
  const time = input.signedAt.toISOString().replace(/\.\d{3}Z$/u, 'Z');
  const props = signedProperties(time, hexBase64(input.certificate), certificate.issuer, certificate.serial);
  const qr = qrOf({
    sellerName: doc.invoice.seller.nameAr !== '' ? doc.invoice.seller.nameAr : doc.invoice.seller.nameEn,
    taxNumber: doc.invoice.taxNumber,
    issuedAt: doc.issuedAt,
    totalWithTax: decimalText(pieces.totalMinor),
    taxTotal: decimalText(pieces.taxMinor),
    hash,
    signature,
    publicKey: certificate.publicKey,
    certificateSignature: certificate.signature,
  });
  const qrReference = `<cac:AdditionalDocumentReference>${el('cbc:ID', 'QR')}<cac:Attachment>${el('cbc:EmbeddedDocumentBinaryObject', qr, { mimeCode: 'text/plain' })}</cac:Attachment></cac:AdditionalDocumentReference>`;
  const placeholder = `<cac:Signature>${el('cbc:ID', 'urn:oasis:names:specification:ubl:signature:Invoice')}${el('cbc:SignatureMethod', 'urn:oasis:names:specification:ubl:dsig:enveloped:xades')}</cac:Signature>`;
  const body = extensions(signature, hash, hexBase64(props), input.certificate, props);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>${ROOT_OPEN}${body}${pieces.before}${qrReference}${placeholder}${pieces.after}${ROOT_CLOSE}`;
  return { xml, hash, uuid: doc.uuid, qr };
}
