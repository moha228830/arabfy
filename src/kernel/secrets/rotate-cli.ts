// Moves every stored secret onto the active key (spec 18.1, SEC-16), the admins' second-step secrets included, and first seals any of those still in plain text, run on the server with the program's settings:
//   SECRETS_KEYS=old:<key>,new:<key> SECRETS_ACTIVE_KEY_ID=new node src/kernel/secrets/rotate-cli.ts [--batch <n>]
// Put the new key in the list and make it active, restart the program, run this, and take the old key out of the list
// when it reports that nothing is left on it. Safe to run again. Prints a count and nothing else: never a value or a key.
import { loadConfig } from '../../config.ts';
import { createDatabase } from '../db/index.ts';
import { rotateAccountMfa, rotateAdminMfa, sealLegacyAdminMfa } from './admin-mfa.ts';
import { rotateSecrets } from './rotate.ts';

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').slice(-1)[0] ?? '')) {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const at = args.indexOf('--batch');
  const batchSize = at === -1 ? undefined : Number(args[at + 1]);
  const { secrets } = loadConfig(process.env);
  if (secrets === undefined || (batchSize !== undefined && !(Number.isInteger(batchSize) && batchSize > 0))) {
    process.stderr.write('usage: SECRETS_KEYS=id:base64,... SECRETS_ACTIVE_KEY_ID=id node src/kernel/secrets/rotate-cli.ts [--batch <n>]\n');
    process.exit(2);
  }
  const db = createDatabase();
  try {
    // The admins' second-step secrets: first any still in plain text (the one-off step), then those on an old key.
    const legacy = await sealLegacyAdminMfa({ db, keyring: secrets });
    const mfa = await rotateAdminMfa({ db, keyring: secrets });
    const accounts = await rotateAccountMfa({ db, keyring: secrets });
    const report = await rotateSecrets({ db, keyring: secrets, ...(batchSize === undefined ? {} : { batchSize }) });
    process.stdout.write(`rotated=${String(report.rotated)} admin_mfa_sealed=${String(legacy.sealed)} admin_mfa_rotated=${String(mfa.rotated)} account_mfa_rotated=${String(accounts.rotated)} active=${secrets.activeId}\n`);
  } finally {
    await db.close();
  }
}
