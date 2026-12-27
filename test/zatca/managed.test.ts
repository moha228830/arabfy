// ZTC-9 (the framework's part): a field an app keeps for itself ("managed": a key it made, a certificate it was given) can be set only by the
// app's own steps. The manifest check refuses a managed field that is not a secret or is required of the merchant; the settings input refuses
// one the merchant tries to write; and a manifest may not smuggle a long value into an ordinary field (only a managed one may hold a token).
import { describe, expect, it } from 'vitest';
import { ZATCA_MANIFEST } from '../../src/apps/zatca/zatca.ts';
import { manifestProblems, type AppManifest } from '../../src/modules/apps/index.ts';
import { splitInput } from '../../src/modules/apps/domain/settings.ts';

const FIELD = ZATCA_MANIFEST.fields[0];
if (FIELD === undefined) throw new Error('a field');
const withField = (field: Partial<NonNullable<typeof FIELD>>): AppManifest => ({ ...ZATCA_MANIFEST, fields: [{ ...FIELD, ...field }] });

describe('ZTC-9: managed fields', () => {
  it('accepts the app\'s own manifest, all five of its fields managed secrets', () => {
    expect(manifestProblems(ZATCA_MANIFEST)).toEqual([]);
    expect(ZATCA_MANIFEST.fields.map((f) => f.key)).toEqual(['private_key', 'compliance_csid', 'compliance_secret', 'csid', 'csid_secret']);
    expect(ZATCA_MANIFEST.fields.every((f) => f.managed === true && f.secret && !f.required)).toBe(true);
  });

  it('refuses a managed field that is not secret, and one the merchant is required to fill', () => {
    expect(manifestProblems(withField({ secret: false })).length).toBeGreaterThan(0);
    expect(manifestProblems(withField({ required: true })).length).toBeGreaterThan(0);
  });

  it('refuses a long value in an ordinary field, and allows it in a managed one', () => {
    expect(manifestProblems(withField({ managed: false, maxLength: 3000 })).length).toBeGreaterThan(0);
    expect(manifestProblems(withField({ maxLength: 3000 }))).toEqual([]);
  });

  it('refuses the merchant\'s value for a managed field, and takes it from the app\'s own step', () => {
    expect(() => splitInput(ZATCA_MANIFEST, { private_key: 'by hand' })).toThrow(/apps\.field_unknown/u);
    expect(splitInput(ZATCA_MANIFEST, { private_key: 'made by the app' }, true).secrets).toEqual({ private_key: 'made by the app' });
  });
});
