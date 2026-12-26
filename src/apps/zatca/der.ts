// The little of ASN.1 DER the ZATCA app needs: to write a certificate request and to read a certificate (its issuer, its serial number and its
// signature). Pure functions on bytes. Nothing here is a general parser: it reads what ZATCA's certificates hold and refuses what it does not know.

const SEQUENCE = 0x30;
const SET = 0x31;
const OBJECT_ID = 0x06;
const INTEGER = 0x02;
const BIT_STRING = 0x03;
const OCTET_STRING = 0x04;
const UTF8_STRING = 0x0c;
const PRINTABLE_STRING = 0x13;

function lengthBytes(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag: number, ...parts: readonly Uint8Array[]): Buffer {
  const content = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), lengthBytes(content.length), content]);
}

export const sequence = (...parts: readonly Uint8Array[]): Buffer => tlv(SEQUENCE, ...parts);
export const set = (...parts: readonly Uint8Array[]): Buffer => tlv(SET, ...parts);
export const octets = (bytes: Uint8Array): Buffer => tlv(OCTET_STRING, bytes);
export const utf8 = (text: string): Buffer => tlv(UTF8_STRING, Buffer.from(text, 'utf8'));
export const printable = (text: string): Buffer => tlv(PRINTABLE_STRING, Buffer.from(text, 'latin1'));
/** A context tag with its content already encoded (explicit when it wraps one element, implicit when it replaces the tag of a set). */
export const context = (number: number, constructed: boolean, ...parts: readonly Uint8Array[]): Buffer => tlv(0x80 | (constructed ? 0x20 : 0) | number, ...parts);
export const integer = (value: number): Buffer => tlv(INTEGER, Buffer.from([value]));
export const bitString = (bytes: Uint8Array): Buffer => tlv(BIT_STRING, Buffer.from([0]), bytes);

/** An object identifier from its dotted text. */
export function oid(dotted: string): Buffer {
  const arcs = dotted.split('.').map((a) => Number(a));
  const [first = 0, second = 0, ...rest] = arcs;
  const bytes: number[] = [first * 40 + second];
  for (const arc of rest) {
    const chunk: number[] = [arc & 0x7f];
    for (let n = Math.floor(arc / 128); n > 0; n = Math.floor(n / 128)) chunk.unshift((n & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return tlv(OBJECT_ID, Buffer.from(bytes));
}

export interface Element {
  readonly tag: number;
  /** The whole element, header included. */
  readonly raw: Buffer;
  /** Its content only. */
  readonly value: Buffer;
}

/** The elements side by side in `bytes` (the children of a constructed element, or a whole file). */
export function elements(bytes: Buffer): Element[] {
  const out: Element[] = [];
  let at = 0;
  while (at < bytes.length) {
    const tag = bytes[at];
    const first = bytes[at + 1];
    if (tag === undefined || first === undefined) throw new RangeError('truncated DER');
    let length = first;
    let header = 2;
    if (first >= 0x80) {
      const count = first & 0x7f;
      if (count === 0 || count > 4) throw new RangeError('unsupported DER length');
      length = 0;
      for (let i = 0; i < count; i += 1) length = length * 256 + (bytes[at + 2 + i] ?? 0);
      header = 2 + count;
    }
    const end = at + header + length;
    if (end > bytes.length) throw new RangeError('truncated DER');
    out.push({ tag, raw: bytes.subarray(at, end), value: bytes.subarray(at + header, end) });
    at = end;
  }
  return out;
}

export const childrenOf = (element: Element): Element[] => elements(element.value);

const SHORT_NAMES: Readonly<Record<string, string>> = {
  '2.5.4.3': 'CN',
  '2.5.4.6': 'C',
  '2.5.4.7': 'L',
  '2.5.4.8': 'ST',
  '2.5.4.10': 'O',
  '2.5.4.11': 'OU',
  '0.9.2342.19200300.100.1.25': 'DC',
};

function oidText(value: Buffer): string {
  const [first = 0, ...rest] = value;
  const arcs: number[] = [Math.floor(first / 40), first % 40];
  let arc = 0;
  for (const byte of rest) {
    arc = arc * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      arcs.push(arc);
      arc = 0;
    }
  }
  return arcs.join('.');
}

/** A distinguished name as ZATCA prints an issuer: the most specific first, `CN=…, DC=…, DC=…`. */
export function nameText(name: Element): string {
  const parts: string[] = [];
  for (const rdn of childrenOf(name)) {
    for (const pair of childrenOf(rdn)) {
      const [type, value] = childrenOf(pair);
      if (type === undefined || value === undefined) continue;
      const id = oidText(type.value);
      parts.push(`${SHORT_NAMES[id] ?? id}=${value.value.toString('utf8')}`);
    }
  }
  return parts.toReversed().join(', ');
}

export interface CertificateParts {
  readonly issuer: string;
  /** The serial number as a decimal text (ZATCA wants it so). */
  readonly serial: string;
  /** The subject's public key, as the DER of its SubjectPublicKeyInfo. */
  readonly publicKey: Buffer;
  /** The certificate's own signature (the BIT STRING's bytes, a DER ECDSA signature). */
  readonly signature: Buffer;
}

/** What a stamp needs of a certificate: its issuer, its serial number, its key and the CA's signature over it. */
export function readCertificate(der: Buffer): CertificateParts {
  const [certificate] = elements(der);
  if (certificate === undefined) throw new RangeError('not a certificate');
  const [toBeSigned, , signatureBits] = childrenOf(certificate);
  if (toBeSigned === undefined || signatureBits === undefined) throw new RangeError('not a certificate');
  let fields = childrenOf(toBeSigned);
  // A version number, [0] explicit, comes first when the certificate is not version 1.
  if (fields[0]?.tag === 0xa0) fields = fields.slice(1);
  const [serial, , issuer, , , spki] = fields;
  if (serial === undefined || issuer === undefined || spki === undefined) throw new RangeError('not a certificate');
  return {
    issuer: nameText(issuer),
    serial: BigInt(`0x${serial.value.toString('hex')}`).toString(10),
    publicKey: spki.raw,
    signature: signatureBits.value.subarray(1),
  };
}
