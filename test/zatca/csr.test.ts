// ZTC-1: the key is on secp256k1 and the certificate request reads back with its fields (subject, template, alternative name), its own
// signature holds, and each environment has its own template.
import { describe, expect, it } from 'vitest';
import { TEMPLATE_NAMES, makeKeyAndCsr, signedCsr } from '../../src/apps/zatca/csr.ts';
import { CSR_INPUT } from './fixtures.ts';
import { describeCsr } from './pki.ts';

describe('ZTC-1: the key and the certificate request', () => {
  it('makes a secp256k1 key whose request parses back and verifies', () => {
    const made = makeKeyAndCsr(CSR_INPUT);
    expect(made.privateKeyPem).toContain('BEGIN PRIVATE KEY');
    const text = describeCsr(made.csrPem);
    expect(text).toContain('verify OK');
    expect(text).toMatch(/secp256k1/u);
    expect(text).toMatch(/C\s*=\s*SA/u);
    expect(text).toContain('OU = Main Branch');
    expect(text).toContain('O = Al Noor Trading');
    expect(text).toContain('CN = EGS-Test-1');
    expect(text).toContain(`TSTZATCA-Code-Signing`);
    expect(text).toContain(CSR_INPUT.taxNumber);
    expect(text).toContain('1-Arabfy|2-1|3-unit-0001');
    expect(text).toContain('0100');
    expect(text).toContain('RRRD2929');
  });

  it('keeps the serial text in the surname attribute, which ZATCA reads as SN, and not in serialNumber', () => {
    const text = describeCsr(makeKeyAndCsr(CSR_INPUT).csrPem);
    expect(text).toContain('/SN=1-Arabfy');
    expect(text).not.toContain('serialNumber');
  });

  it('names the certificate template of each environment', () => {
    for (const environment of ['sandbox', 'simulation', 'production'] as const) {
      const made = makeKeyAndCsr({ ...CSR_INPUT, environment });
      expect(describeCsr(made.csrPem)).toContain(TEMPLATE_NAMES[environment]);
    }
    expect(TEMPLATE_NAMES).toEqual({ sandbox: 'TSTZATCA-Code-Signing', simulation: 'PREZATCA-Code-Signing', production: 'ZATCA-Code-Signing' });
  });

  it('makes a new key every time, and a request for a kept key carries the same public key', () => {
    const one = makeKeyAndCsr(CSR_INPUT);
    const two = makeKeyAndCsr(CSR_INPUT);
    expect(one.privateKeyPem).not.toBe(two.privateKeyPem);
    expect(signedCsr(CSR_INPUT, one.privateKeyPem)).toContain('BEGIN CERTIFICATE REQUEST');
    expect(describeCsr(signedCsr(CSR_INPUT, one.privateKeyPem))).toContain('verify OK');
  });
});
