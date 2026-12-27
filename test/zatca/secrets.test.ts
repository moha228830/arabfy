// ZTC-9: the unit's private key and the secrets ZATCA hands out are kept sealed in the store's secrets vault and nowhere else: not in a
// column of any table, not in any answer of any route, not in a log line, not in a refusal; and another store cannot read them.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createZatcaKit, ZATCA_TEST_OTP, type ZatcaKit } from './kit.ts';
import type { TaxShop } from '../tax/kit.ts';

let kit: ZatcaKit;
beforeAll(async () => {
  kit = await createZatcaKit();
});
afterAll(async () => {
  await kit.close();
});

/** Every text a secret could leak through: the rows of every table of the database, as text. */
async function everyRowAsText(): Promise<string> {
  const tables = await kit.rows<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'store_secrets'");
  const parts: string[] = [];
  for (const { table_name: name } of tables) parts.push(JSON.stringify((await kit.rows(`SELECT to_jsonb(t) AS j FROM "${name}" t`)).map((r) => r['j'])));
  return parts.join('\n');
}

async function stored(shop: TaxShop): Promise<string[]> {
  return (await kit.rows<{ envelope: string }>("SELECT envelope FROM store_secrets WHERE store_id = $1 AND name LIKE 'app.zatca.%'", [shop.merchant.storeId])).map((r) => r.envelope);
}

describe('ZTC-9: secrets', () => {
  it('keeps the key and the secrets out of every column, answer, log line and refusal', async () => {
    const lines: string[] = [];
    const take = (chunk: string | Uint8Array): boolean => {
      lines.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString());
      return true;
    };
    const say = (...args: unknown[]): void => void lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    const spies = [vi.spyOn(process.stdout, 'write').mockImplementation(take), vi.spyOn(process.stderr, 'write').mockImplementation(take), vi.spyOn(console, 'log').mockImplementation(say), vi.spyOn(console, 'error').mockImplementation(say), vi.spyOn(console, 'warn').mockImplementation(say)];
    const answers: string[] = [];
    const shop = await kit.saudiShop();
    const note = async (reply: Awaited<ReturnType<ZatcaKit['call']>>): Promise<void> => void answers.push(JSON.stringify(reply.body));
    try {
      await note(await kit.call(shop, 'PUT', `/v1/stores/${shop.merchant.storeId}/einvoice/unit`, kit.details()));
      await note(await kit.call(shop, 'POST', `/v1/stores/${shop.merchant.storeId}/einvoice/unit/csid`, { otp: '000000' }));
      await note(await kit.call(shop, 'POST', `/v1/stores/${shop.merchant.storeId}/einvoice/unit/csid`, { otp: ZATCA_TEST_OTP }));
      await note(await kit.call(shop, 'POST', `/v1/stores/${shop.merchant.storeId}/einvoice/unit/checks`));
      await note(await kit.call(shop, 'POST', `/v1/stores/${shop.merchant.storeId}/einvoice/unit/activate`));
      for (let i = 0; i < 2; i += 1) await kit.invoice(shop);
      await kit.einvoice.signDue();
      await kit.einvoice.reportDue();
      await note(await kit.call(shop, 'GET', `/v1/stores/${shop.merchant.storeId}/einvoice/unit`));
      await note(await kit.call(shop, 'GET', `/v1/stores/${shop.merchant.storeId}/einvoice/submissions?filter=all`));
      await note(await kit.call(shop, 'GET', `/v1/stores/${shop.merchant.storeId}/einvoice/attention`));
      await note(await kit.call(shop, 'GET', `/v1/stores/${shop.merchant.storeId}/apps`));
      await note(await kit.call(shop, 'GET', `/v1/stores/${shop.merchant.storeId}/apps/zatca`));
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    const key = await kit.composition.apps.resolveApp(shop.merchant.storeId, 'zatca', 'new');
    expect(key).toBeDefined();
    const secrets = [...kit.zatca.secrets, 'BEGIN PRIVATE KEY'];
    expect(secrets.length).toBeGreaterThan(4);
    const open = [await everyRowAsText(), answers.join('\n'), lines.join('\n')];
    for (const where of open) for (const secret of secrets) expect(where).not.toContain(secret);
    // The key is not in the vault in the open either: only sealed envelopes.
    for (const envelope of await stored(shop)) {
      expect(envelope.startsWith('v1:')).toBe(true);
      for (const secret of secrets) expect(envelope).not.toContain(secret);
    }
    // The headers the gateway saw carried the credentials (that is the call), and the app's answer to the merchant never echoes them.
    expect(JSON.stringify(kit.zatca.requests.map((r) => r.headers['authorization'] ?? ''))).toContain('Basic');
  });

  it('shows the app\'s settings with no field the merchant did not set: the managed secrets are hidden', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    const view = JSON.stringify((await kit.call(shop, 'GET', `/v1/stores/${shop.merchant.storeId}/apps/zatca`)).body);
    for (const name of ['private_key', 'compliance_csid', 'compliance_secret', 'csid', 'csid_secret']) expect(view).not.toContain(`"${name}"`);
  });

  it('refuses a merchant who tries to write a managed secret through the settings route', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    const reply = await kit.call(shop, 'PUT', `/v1/stores/${shop.merchant.storeId}/apps/zatca/settings`, { fields: { private_key: 'pasted-by-hand' } });
    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(reply.body)).not.toContain('pasted-by-hand');
  });

  it('cannot read another store\'s secrets, units or documents (row level security)', async () => {
    const [one, two] = [await kit.saudiShop(), await kit.saudiShop()];
    await kit.onboard(one);
    await kit.onboard(two);
    await kit.invoice(one);
    await kit.einvoice.signDue();
    const pool = kit.http.h.td.rawPool('arabfy_app');
    const asStore = async (storeId: string | null, sqlText: string): Promise<number> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.store_id', $1, true)", [storeId ?? '']);
        const result = await client.query(sqlText);
        await client.query('ROLLBACK');
        return result.rowCount ?? 0;
      } finally {
        client.release();
      }
    };
    for (const table of ['einvoice_units', 'einvoice_submissions', 'einvoice_pending', 'store_secrets']) {
      expect(await asStore(null, `SELECT * FROM ${table}`)).toBe(0);
      expect(await asStore(two.merchant.storeId, `SELECT * FROM ${table} WHERE store_id = '${one.merchant.storeId}'`)).toBe(0);
    }
    expect(await asStore(one.merchant.storeId, 'SELECT * FROM einvoice_submissions')).toBeGreaterThan(0);
    // Another store's merchant sees no document of this one through the use cases either.
    expect((await kit.einvoice.submissions(two.merchant.actor, { filter: 'all' })).items).toEqual([]);
  });
});
