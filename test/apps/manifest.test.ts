// APP-1 (spec 18.4): every app has one fixed manifest; the framework knows an app by it and by nothing else. A manifest that is
// not acceptable stops the program from starting.
import { describe, expect, it } from 'vitest';
import { PAYMENT_APPS } from '../../src/apps/catalogue.ts';
import { createAppsService, manifestProblems, secretName, servesCurrency, type AppManifest } from '../../src/modules/apps/index.ts';
import { PLAN_CODES } from '../../src/modules/plans/index.ts';

function manifestOf(id: string): AppManifest {
  const found = PAYMENT_APPS.find((a) => a.manifest.id === id);
  if (found === undefined) throw new Error(`no app ${id}`);
  return found.manifest;
}
const GOOD = manifestOf('moyasar');
const FIRST_FIELD = GOOD.fields[0] ?? { key: 'x', label: { ar: 'س', en: 'x' }, secret: true, required: true, maxLength: 10 };
const { method: _method, ...WITHOUT_METHOD } = GOOD;

function service(manifest: AppManifest): () => unknown {
  return () =>
    createAppsService({
      repository: { inStore: () => Promise.reject(new Error('no database')), dueInbound: () => Promise.resolve([]) },
      manifests: [manifest],
      kinds: [],
      vault: { put: () => Promise.resolve(), get: () => Promise.resolve(undefined), remove: () => Promise.resolve() },
      httpFor: () => ({ request: () => Promise.reject(new Error('no network')) }),
      publicApi: 'https://api.arabfy.test',
    });
}

describe('APP-1: manifests', () => {
  it('are acceptable for every app of the catalogue, with both languages everywhere', () => {
    expect(PAYMENT_APPS.map((a) => a.manifest.id)).toEqual(['moyasar', 'paymob', 'myfatoorah']);
    for (const { manifest } of PAYMENT_APPS) {
      expect(manifestProblems(manifest)).toEqual([]);
      expect(manifest.kind).toBe('payment');
      expect(manifest.method).toBe('card');
      expect(manifest.plans.every((p) => PLAN_CODES.includes(p))).toBe(true);
      expect(manifest.fields.some((f) => f.secret)).toBe(true);
      for (const field of manifest.fields) expect([field.label.ar, field.label.en].every((t) => t.trim() !== '')).toBe(true);
    }
  });

  it('say which country and currency each gateway serves, and a store of another country is not served', () => {
    const moyasar = manifestOf('moyasar');
    const paymob = manifestOf('paymob');
    expect(servesCurrency(moyasar, 'SAR')).toBe(true);
    expect(servesCurrency(moyasar, 'EGP')).toBe(false);
    expect(servesCurrency(paymob, 'EGP')).toBe(true);
    expect(servesCurrency(paymob, 'USD')).toBe(false);
  });

  it('keep each key under a name of its own app, so one app cannot read another’s', () => {
    expect(secretName('moyasar', 'secret_key')).toBe('app.moyasar.secret_key');
    expect(secretName('paymob', 'secret_key')).not.toBe(secretName('moyasar', 'secret_key'));
  });

  it.each<[string, AppManifest]>([
    ['an id with upper case', { ...GOOD, id: 'Moyasar' }],
    ['a payment app with no method', WITHOUT_METHOD],
    ['a name in one language only', { ...GOOD, name: { ar: '', en: 'x' } }],
    ['no host', { ...GOOD, hosts: [] }],
    ['a host that is an address with a path', { ...GOOD, hosts: ['https://x.test/a'] }],
    ['a pattern that is not a regular expression', { ...GOOD, fields: [{ ...FIRST_FIELD, pattern: '(' }] }],
    ['the same field twice', { ...GOOD, fields: [...GOOD.fields, ...GOOD.fields] }],
    ['a payment app with no key to keep', { ...GOOD, fields: GOOD.fields.map((f) => ({ ...f, secret: false })) }],
  ])('are refused with %s, and the program does not start with it', (_name, manifest) => {
    expect(manifestProblems(manifest)).not.toEqual([]);
    expect(service(manifest)).toThrow();
  });

  it('start the program when they are acceptable', () => {
    expect(service(GOOD)).not.toThrow();
  });
});
