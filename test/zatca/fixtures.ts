// Made-up identities and a fixed clock for the ZATCA tests. Every figure and name here is invented.
import { randomUUID } from 'node:crypto';
import { makeKeyAndCsr, type CsrInput } from '../../src/apps/zatca/csr.ts';
import { sampleDocuments } from '../../src/apps/zatca/samples.ts';
import { INITIAL_PIH, signDocument } from '../../src/apps/zatca/sign.ts';
import type { DocumentToSign, SignedDocument, UnitIdentity } from '../../src/modules/einvoice/index.ts';
import { issueCertificate } from './pki.ts';

export const NOW = new Date('2026-05-14T09:30:15.000Z');
export const SELLER = { taxNumber: '399999999900003', nameAr: 'مؤسسة النور للتجارة', nameEn: 'Al Noor Trading' } as const;

export const UNIT: UnitIdentity = {
  unitName: 'EGS-Test-1', branch: 'Main Branch', industry: 'Retail', shortAddress: 'RRRD2929', street: 'Olaya Street', buildingNumber: '1234', district: 'Al Malaz',
  city: 'Riyadh', postalCode: '12345', idScheme: 'CRN', idNumber: '1010010000', exemptionCode: 'VATEX-SA-29',
};

export const CSR_INPUT: CsrInput = {
  environment: 'sandbox', taxNumber: SELLER.taxNumber, organization: SELLER.nameEn, branch: UNIT.branch, unitName: UNIT.unitName, unitId: 'unit-0001', industry: UNIT.industry, address: UNIT.shortAddress,
};

export interface Signer {
  readonly privateKeyPem: string;
  readonly certificate: string;
  readonly token: string;
  readonly authority: string;
}

/** A new key with a certificate for it from the test authority. */
export function newSigner(input: CsrInput = CSR_INPUT): Signer {
  const made = makeKeyAndCsr(input);
  return { privateKeyPem: made.privateKeyPem, ...issueCertificate(made.csrPem) };
}

/** The three sample documents, ready to sign (a counter, the first previous hash, a fixed id). */
export function samples(inclusive = true): readonly DocumentToSign[] {
  return sampleDocuments(SELLER, UNIT, NOW, inclusive).map((d, i) => ({ ...d, uuid: `00000000-0000-4000-8000-00000000000${String(i + 1)}`, icv: BigInt(i + 1), pih: INITIAL_PIH }));
}

export function signed(doc: DocumentToSign, signer: Signer): SignedDocument {
  return signDocument({ doc, privateKeyPem: signer.privateKeyPem, certificate: signer.certificate, signedAt: NOW });
}

export const freshUuid = (): string => randomUUID();
