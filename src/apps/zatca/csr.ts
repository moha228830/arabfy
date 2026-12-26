// The key and the certificate request of one unit (spec 18.9, ZTC-1). ZATCA's own tools make the key on the curve secp256k1 (the
// documents also say P-256; the two are different curves, and the sandbox is the judge: the spec records which one it accepted).
// The request is a PKCS#10 request signed with ECDSA and SHA-256, with the subject and the extensions of ZATCA's configuration file:
//   subject             C, OU (the branch), O (the taxpayer), CN (the unit's name)
//   template extension  1.3.6.1.4.1.311.20.2, a printable string naming the environment's certificate template
//   alternative name    a directory name: serialNumber (1-maker|2-model|3-unit id), UID (the VAT number), title (the document kinds,
//                       four digits, `0100` for simplified), registeredAddress, businessCategory (the industry)
// Pure: the key is the only thing that is made at random.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { bitString, context, octets, oid, printable, sequence, set, tlv, utf8 } from './der.ts';

export const ZATCA_ENVIRONMENTS = ['sandbox', 'simulation', 'production'] as const;
export type ZatcaEnvironment = (typeof ZATCA_ENVIRONMENTS)[number];

/** The certificate template each environment's CA expects in the request. */
export const TEMPLATE_NAMES: Readonly<Record<ZatcaEnvironment, string>> = {
  sandbox: 'TSTZATCA-Code-Signing',
  simulation: 'PREZATCA-Code-Signing',
  production: 'ZATCA-Code-Signing',
};

export interface CsrInput {
  readonly environment: ZatcaEnvironment;
  readonly taxNumber: string;
  /** The taxpayer's name (O). */
  readonly organization: string;
  /** The branch (OU). */
  readonly branch: string;
  /** The unit's name (CN). */
  readonly unitName: string;
  /** The unit's own id, in the serial text. */
  readonly unitId: string;
  readonly industry: string;
  /** The national short address, or free text. */
  readonly address: string;
}

export interface MadeCsr {
  readonly privateKeyPem: string;
  readonly csrPem: string;
}

const ECDSA_SHA256 = '1.2.840.10045.4.3.2';
const EXTENSION_REQUEST = '1.2.840.113549.1.9.14';
const SUBJECT_ALT_NAME = '2.5.29.17';
const TEMPLATE_OID = '1.3.6.1.4.1.311.20.2';
// ZATCA's configuration names it SN, which OpenSSL reads as the surname (2.5.4.4), not the serialNumber (2.5.4.5).
const SERIAL_NUMBER = '2.5.4.4';
const UID = '0.9.2342.19200300.100.1.1';
const TITLE = '2.5.4.12';
const REGISTERED_ADDRESS = '2.5.4.26';
const BUSINESS_CATEGORY = '2.5.4.15';

const attribute = (id: string, value: Buffer): Buffer => set(sequence(oid(id), value));

/** The serial text of a unit: 1-maker|2-model|3-unit id (ZATCA checks the three parts). */
export const egsSerial = (unitId: string): string => `1-Arabfy|2-1|3-${unitId}`;

function extension(id: string, value: Buffer): Buffer {
  return sequence(oid(id), octets(value));
}

export function csrInfo(input: CsrInput, publicKeyDer: Buffer): Buffer {
  const subject = sequence(
    attribute('2.5.4.6', printable('SA')),
    attribute('2.5.4.11', utf8(input.branch)),
    attribute('2.5.4.10', utf8(input.organization)),
    attribute('2.5.4.3', utf8(input.unitName)),
  );
  const alternative = sequence(
    attribute(SERIAL_NUMBER, utf8(egsSerial(input.unitId))),
    attribute(UID, utf8(input.taxNumber)),
    attribute(TITLE, utf8('0100')),
    attribute(REGISTERED_ADDRESS, utf8(input.address)),
    attribute(BUSINESS_CATEGORY, utf8(input.industry)),
  );
  const extensions = sequence(
    extension(TEMPLATE_OID, printable(TEMPLATE_NAMES[input.environment])),
    extension(SUBJECT_ALT_NAME, sequence(context(4, true, alternative))),
  );
  const requested = sequence(oid(EXTENSION_REQUEST), set(extensions));
  return sequence(tlv(0x02, Buffer.from([0])), subject, publicKeyDer, context(0, true, requested));
}

const pem = (label: string, der: Buffer): string => `-----BEGIN ${label}-----\n${(der.toString('base64').match(/.{1,64}/gu) ?? []).join('\n')}\n-----END ${label}-----\n`;

/** A new key and the request for it. The key is returned as text for the secrets store and is kept nowhere else. */
export function makeKeyAndCsr(input: CsrInput): MadeCsr {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp256k1' });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { privateKeyPem, csrPem: signedCsr(input, privateKeyPem, publicKey.export({ type: 'spki', format: 'der' })) };
}

/** The request for a key we hold already (a renewal keeps the key's place in the secrets store, or makes a new one: the caller chooses). */
export function signedCsr(input: CsrInput, privateKeyPem: string, publicKeyDer: Buffer = createPublicKey(createPrivateKey(privateKeyPem)).export({ type: 'spki', format: 'der' })): string {
  const info = csrInfo(input, publicKeyDer);
  const signature = sign('sha256', info, createPrivateKey(privateKeyPem));
  return pem('CERTIFICATE REQUEST', sequence(info, sequence(oid(ECDSA_SHA256)), bitString(signature)));
}
