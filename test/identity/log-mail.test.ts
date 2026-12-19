// The mail sender of development and tests: it says WHO a confirmation went to
// and never the code. A real provider is the platform's later work (m7); until
// then nothing in a log can be used to confirm an address.
import { describe, expect, it } from 'vitest';
import { createLogMailSender } from '../../src/modules/identity/infra/log-mail-sender.ts';

describe('the log mail sender', () => {
  it('writes the recipient and nothing that could confirm the address', async () => {
    const lines: { event: string; fields: Readonly<Record<string, unknown>> }[] = [];
    const sender = createLogMailSender((event, fields) => lines.push({ event, fields }));
    await sender.sendConfirmationCode({ to: 'merchant@example.com', code: '482913', expiresAt: new Date('2030-01-01T00:30:00.000Z') });
    expect(lines).toEqual([{ event: 'mail.confirmation', fields: { to: 'merchant@example.com' } }]);
    expect(JSON.stringify(lines)).not.toContain('482913');
  });

  it('resolves, so a request for a code does not fail where nothing is delivered', async () => {
    const sender = createLogMailSender(() => undefined);
    await expect(sender.sendConfirmationCode({ to: 'a@example.com', code: '000000', expiresAt: new Date() })).resolves.toBeUndefined();
  });
});
