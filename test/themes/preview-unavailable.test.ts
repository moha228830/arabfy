// A database that is busy or gone while a preview token is being checked is
// "unavailable" (503 and Retry-After), like every other storefront read,
// never a bare 500 from the framework.
import { describe, expect, it } from 'vitest';
import { createPreviewTokens } from '../../src/modules/themes/application/preview-token.ts';
import { createPostgresPreviewTokenStore } from '../../src/modules/themes/infra/postgres-preview-tokens.ts';

const dropped = Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' });
const bug = Object.assign(new Error('relation "preview_tokens" does not exist'), { code: '42P01' });

function tokensOver(error: Error) {
  const store = createPostgresPreviewTokenStore({ withStore: () => Promise.reject(error) });
  return createPreviewTokens({ store });
}

describe('checking a preview token when the database fails', () => {
  it('a dropped connection is unavailable', async () => {
    await expect(tokensOver(dropped).resolve({ storeId: 's', token: '0123456789abcdef0123' })) // gitleaks:allow (fake preview token)
      .rejects.toMatchObject({ kind: 'unavailable', code: 'storefront.data_unavailable' });
  });

  it('a bug stays the error it is', async () => {
    await expect(tokensOver(bug).resolve({ storeId: 's', token: '0123456789abcdef0123' })).rejects.toBe(bug); // gitleaks:allow (fake preview token)
  });
});
