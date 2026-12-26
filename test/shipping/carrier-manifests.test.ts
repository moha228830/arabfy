// CAR-2: each carrier app has one fixed manifest the framework knows it by: acceptable, in both languages, every key a secret, the
// carrier's own hosts and no others, and a stated way of hearing from the carrier (push or sweep).
import { describe, expect, it } from 'vitest';
import { PAYMENT_APPS, SHIPPING_APPS } from '../../src/apps/catalogue.ts';
import { manifestProblems, servesCurrency, type AppManifest } from '../../src/modules/apps/index.ts';

const byId = (id: string): AppManifest => {
  const found = SHIPPING_APPS.find((a) => a.manifest.id === id);
  if (found === undefined) throw new Error(`no carrier app ${id}`);
  return found.manifest;
};

describe('CAR-2: the carrier manifests', () => {
  it('are acceptable and of the shipping kind, with both languages everywhere', () => {
    for (const { manifest } of SHIPPING_APPS) {
      expect(manifestProblems(manifest)).toEqual([]);
      expect(manifest.kind).toBe('shipping');
      expect(manifest.fields.length).toBeGreaterThan(0);
      for (const field of manifest.fields) expect(field.label.ar !== '' && field.label.en !== '').toBe(true);
    }
  });

  it('keep every key, token, password and pin as a secret, and no setting that is a credential in the open', () => {
    const secrets = {
      bosta: ['api_key', 'webhook_secret'],
      oto: ['refresh_token', 'webhook_secret'],
      aramex: ['username', 'password', 'account_number', 'account_pin'],
    } as const;
    for (const [id, keys] of Object.entries(secrets)) {
      expect(byId(id).fields.filter((f) => f.secret).map((f) => f.key).toSorted()).toEqual([...keys].toSorted());
      const open = byId(id).fields.filter((f) => !f.secret).map((f) => f.key);
      for (const key of open) expect(key).not.toMatch(/key|token|secret|password|pin/u);
    }
  });

  it('may reach their own carrier\'s hosts and nobody else', () => {
    expect(byId('bosta').hosts.toSorted()).toEqual(['app.bosta.co', 'stg-app.bosta.co']);
    expect(byId('oto').hosts.toSorted()).toEqual(['api.tryoto.com', 'staging-api.tryoto.com']);
    expect(byId('aramex').hosts.toSorted()).toEqual(['ws.aramex.net', 'ws.dev.aramex.net']);
    const all = SHIPPING_APPS.flatMap((a) => a.manifest.hosts);
    expect(new Set(all).size).toBe(all.length);
  });

  it('say how they hear from the carrier: Bosta and OTO are told, Aramex is asked', () => {
    expect(byId('bosta').push).toBe(true);
    expect(byId('oto').push).toBe(true);
    expect(byId('aramex').push).toBe(false);
  });

  it('serve the countries and currencies of their carrier', () => {
    expect(servesCurrency(byId('bosta'), 'EGP')).toBe(true);
    expect(servesCurrency(byId('bosta'), 'SAR')).toBe(false);
    expect(servesCurrency(byId('oto'), 'SAR')).toBe(true);
    expect(servesCurrency(byId('oto'), 'EGP')).toBe(false);
    expect(servesCurrency(byId('aramex'), 'SAR')).toBe(true);
    expect(servesCurrency(byId('aramex'), 'EGP')).toBe(true);
  });

  it('are refused when a payment app says whether it pushes, and the ids are the carriers\' own and unique across all apps', () => {
    const [first] = PAYMENT_APPS;
    if (first === undefined) throw new Error('no payment app');
    expect(manifestProblems({ ...first.manifest, push: true }).join()).toContain('only a shipping app says whether it pushes');
    const ids = [...PAYMENT_APPS, ...SHIPPING_APPS].map((a) => a.manifest.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
