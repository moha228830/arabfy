// Shared by the m22 panel browser tests: a call to /v1 as the signed-in page makes it (to seed and to check from the outside
// what a screen did), read through a schema so nothing is trusted unchecked.
import type { Page } from 'playwright';
import { z } from 'zod';

const Body = z.record(z.string(), z.unknown());
const Rows = z.array(Body);

export interface Reply {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

export async function callStore(page: Page, storeId: string, method: string, path: string, body?: unknown): Promise<Reply> {
  const raw = await page.evaluate(
    async ([verb, url, payload]) => {
      const reply = await fetch(url ?? '', {
        method: verb,
        headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, 'content-type': 'application/json' },
        ...(payload === undefined ? {} : { body: payload }),
      });
      return { status: reply.status, text: await reply.text() };
    },
    [method, `/v1/stores/${storeId}${path}`, body === undefined ? undefined : JSON.stringify(body)] as const,
  );
  return { status: raw.status, body: raw.text === '' ? {} : Body.parse(JSON.parse(raw.text)) };
}

/** A list the server sent, as rows; anything else is no rows. */
export const rowsOf = (value: unknown): readonly Record<string, unknown>[] => {
  const parsed = Rows.safeParse(value);
  return parsed.success ? parsed.data : [];
};

/** The list a route answers as its whole body. */
export async function listOf(page: Page, storeId: string, path: string): Promise<readonly Record<string, unknown>[]> {
  const text = await page.evaluate(async (url) => (await fetch(url, { headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}` } })).text(), `/v1/stores/${storeId}${path}`);
  return rowsOf(JSON.parse(text));
}
