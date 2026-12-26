// ZATCA e-invoicing, phase 2 (Saudi Arabia, riyals), from ZATCA's public developer documents (spec 18.9). The base keeps the legal records and
// the sequence; this app is the part that knows ZATCA's formats and talks to its gateway:
//   key and request   an ECDSA key on secp256k1 and a PKCS#10 request with the fields ZATCA reads (csr.ts)
//   certificates      the compliance certificate (with the one-time password), the three sample documents through the compliance check, the
//                     production certificate; a renewal with a new password. The key and the certificates are `managed` fields: the base seals
//                     them when the app's own onboarding says so, and the merchant never types them.
//   documents         the UBL 2.1 XML and its XAdES signature, the hash, the phase-2 QR (xml.ts, sign.ts): pure functions of part A's frozen figures
//   reporting         a signed simplified document, POSTed to the reporting endpoint
// The app touches no database and no disk, and calls only ZATCA's gateway host through the door it is given.
import { randomUUID } from 'node:crypto';
import type { AppManifest, AppRuntime, VerifyOutcome } from '../../modules/apps/index.ts';
import type { StepResult, TaxInvoicer } from '../../modules/einvoice/index.ts';
import type { TaxInvoiceApp } from '../types.ts';
import { askComplianceCsid, askProductionCsid, askRenewal, checkCompliance, reportDocument, ZATCA_HOST, type Credentials } from './api.ts';
import { makeKeyAndCsr } from './csr.ts';
import { sampleDocuments } from './samples.ts';
import { INITIAL_PIH, signDocument } from './sign.ts';

const managed = (key: string, ar: string, en: string, maxLength: number) => ({ key, label: { ar, en }, secret: true, required: false, managed: true, maxLength }) as const;

export const ZATCA_MANIFEST: AppManifest = {
  id: 'zatca',
  kind: 'tax_invoice',
  name: { ar: 'الفوترة الإلكترونية (هيئة الزكاة)', en: 'E-invoicing (ZATCA)' },
  description: {
    ar: 'أرسل فواتير متجرك وإشعاراته الدائنة إلى هيئة الزكاة والضريبة والجمارك (فاتورة، المرحلة الثانية): تُوقَّع كل فاتورة وتُرسل خلال 24 ساعة، ويُحفظ ردّ الهيئة. للمتاجر السعودية المسجّلة في الضريبة.',
    en: 'Send your store’s invoices and credit notes to ZATCA (Fatoora, phase 2): each is signed and reported within 24 hours, and ZATCA’s answer is kept. For Saudi stores registered for VAT.',
  },
  fields: [
    managed('private_key', 'مفتاح التوقيع', 'Signing key', 1000),
    managed('compliance_csid', 'شهادة فحص الامتثال', 'Compliance certificate', 4000),
    managed('compliance_secret', 'سرّ شهادة فحص الامتثال', 'Compliance certificate secret', 500),
    managed('csid', 'شهادة الإنتاج', 'Production certificate', 4000),
    managed('csid_secret', 'سرّ شهادة الإنتاج', 'Production certificate secret', 500),
  ],
  events: [],
  plans: ['growth', 'scale'],
  countries: ['SA'],
  currencies: ['SAR'],
  hosts: [ZATCA_HOST],
};

function credentials(runtime: AppRuntime, token: string, secret: string): Credentials {
  const t = runtime.secrets[token];
  const s = runtime.secrets[secret];
  if (t === undefined || t === '' || s === undefined || s === '') throw new Error('zatca is not set up');
  return { token: t, secret: s };
}

const keyOf = (runtime: AppRuntime): string => {
  const key = runtime.secrets['private_key'];
  if (key === undefined || key === '') throw new Error('zatca is not set up');
  return key;
};

/** The certificate as ZATCA hands it over: the token is the base64 of the certificate's own base64 text. */
const certificateOf = (token: string): string => Buffer.from(token, 'base64').toString('utf8');

const ok = <T>(value: T): StepResult<T> => ({ ok: true, value });

function invoicerOf(runtime: AppRuntime): TaxInvoicer {
  return {
    makeCsr(input) {
      const made = makeKeyAndCsr({
        environment: input.environment,
        taxNumber: input.taxNumber,
        organization: input.organization,
        branch: input.identity.branch,
        unitName: input.identity.unitName,
        unitId: input.unitId,
        industry: input.identity.industry,
        address: input.identity.shortAddress,
      });
      return { privateKeyPem: made.privateKeyPem, csr: made.csrPem };
    },

    complianceCsid: (input) => askComplianceCsid(runtime, input.environment, input.csr, input.otp),

    async checkSamples(input) {
      const compliance = credentials(runtime, 'compliance_csid', 'compliance_secret');
      const key = keyOf(runtime);
      const certificate = certificateOf(compliance.token);
      let pih = INITIAL_PIH;
      let icv = 1n;
      for (const sample of sampleDocuments(input.seller, input.identity, input.now)) {
        const signed = signDocument({ doc: { ...sample, uuid: randomUUID(), icv, pih }, privateKeyPem: key, certificate, signedAt: input.now });
        const result = await checkCompliance(runtime, input.environment, compliance, signed);
        if (!result.ok) return { ok: false, failure: { ...result.failure, code: `${result.failure.code}:${sample.kind}` }, unreachable: result.unreachable };
        pih = signed.hash;
        icv += 1n;
      }
      return ok(null);
    },

    productionCsid: (input) => askProductionCsid(runtime, input.environment, credentials(runtime, 'compliance_csid', 'compliance_secret'), input.requestId),

    renew: (input) => askRenewal(runtime, input.environment, credentials(runtime, 'csid', 'csid_secret'), input.csr, input.otp),

    sign: (input) => signDocument({ doc: input.doc, privateKeyPem: keyOf(runtime), certificate: certificateOf(credentials(runtime, 'csid', 'csid_secret').token), signedAt: input.signedAt }),

    report: (input) => reportDocument(runtime, input.environment, credentials(runtime, 'csid', 'csid_secret'), input),
  };
}

export const zatca: TaxInvoiceApp = {
  manifest: ZATCA_MANIFEST,
  create: invoicerOf,

  /** The app holds what it needs: a key and a production certificate. ZATCA is asked nothing here (the certificate was just given by ZATCA). */
  verify(runtime: AppRuntime): Promise<VerifyOutcome> {
    const has = (name: string): boolean => (runtime.secrets[name] ?? '') !== '';
    return Promise.resolve(has('private_key') && has('csid') && has('csid_secret') ? { ok: true } : { ok: false, reason: 'rejected' });
  },
};

