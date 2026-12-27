// KEY-9 (spec 18.12): the token is written nowhere: no log line, audit row, event, stored answer or error answer.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { scrubText } from '../../src/kernel/redact.ts';
import { createDevKit, type DevKit, type Shop } from './kit.ts';

let kit: DevKit;
let shop: Shop;
beforeAll(async () => {
  kit = await createDevKit();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

describe('a token', () => {
  it('appears in no log line, row or answer, on any path a request can take', async () => {
    const written: string[] = [];
    const keep = (chunk: unknown): boolean => {
      written.push(String(chunk));
      return true;
    };
    const spies = [vi.spyOn(process.stdout, 'write').mockImplementation(keep), vi.spyOn(process.stderr, 'write').mockImplementation(keep)];
    const { token, id } = await kit.key(shop, ['read_products', 'write_products']);
    const wrong = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    const answers = [
      await kit.call({ url: `${shop.base}/catalog/products/${shop.productId}`, token }),
      await kit.call({ url: `${shop.base}/sales/orders`, token }),
      await kit.call({ url: `${shop.base}/catalog/products/${shop.productId}`, token: wrong }),
      await kit.call({ method: 'PATCH', url: `${shop.base}/catalog/products/${shop.productId}`, token, body: { nonsense: token } }),
      await kit.call({ url: `${shop.base}/api-keys`, token }),
      // A careless client that puts its key in the address.
      await kit.call({ url: `${shop.base}/catalog/products/${token}`, token }),
      await kit.call({ url: `/v1/nothing/${token}` }),
    ];
    await kit.call({ method: 'POST', url: `${shop.base}/api-keys/${id}/revoke`, token: shop.merchant.owner.sessionToken });
    answers.push(await kit.call({ url: `${shop.base}/catalog/products/${shop.productId}`, token }));

    for (const spy of spies) spy.mockRestore();
    const secret = token.slice(21);
    const everywhere = [
      ...kit.logs,
      ...written,
      ...answers.map((a) => `${a.text}\n${JSON.stringify(a.headers)}`),
      ...(await kit.rows<{ whole: string }>('SELECT audit_log::text AS whole FROM audit_log UNION ALL SELECT outbox_events::text FROM outbox_events UNION ALL SELECT api_keys::text FROM api_keys UNION ALL SELECT convert_from(body, \'UTF8\') FROM idempotency_keys WHERE body IS NOT NULL')).map((r) => r.whole),
    ];
    expect(written.join('')).toContain('"event":"request"');
    for (const line of everywhere) expect(line).not.toContain(secret);
  });

  it('is taken out of any text the program scrubs', () => {
    const { token } = { token: `arf_${'c'.repeat(16)}_${'D'.repeat(43)}` };
    expect(scrubText(`failed with ${token} in the middle`)).not.toContain('DDDD');
    expect(scrubText(`secret whsec_${'E'.repeat(43)}`)).not.toContain('EEEE');
  });
});
