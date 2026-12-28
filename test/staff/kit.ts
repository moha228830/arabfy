// Set-up for the staff invitation tests: the stores rig, the invitation service on the same database, the
// directory of account addresses as the identity module answers it (its own transaction on the same database,
// as src/compose/staff.ts wires it), and a mailer that keeps what it was asked to send.
import { randomUUID } from 'node:crypto';
import type { Actor, Principal } from '../../src/kernel/actor.ts';
import { createPostgresIdentityStore } from '../../src/modules/identity/infra/postgres-identity-store.ts';
import { createPostgresInvites } from '../../src/modules/stores/infra/postgres-invites.ts';
import { createStaffService, type InviteMail, type StaffService } from '../../src/modules/stores/index.ts';
import { createRig, ensureAccount, makeStore, ownerActor, type Rig } from '../stores/kit.ts';

export interface StaffRig {
  readonly rig: Rig;
  readonly staff: StaffService;
  readonly mails: InviteMail[];
  /** Makes the mailer fail from now on. */
  failMail(on: boolean): void;
}

export async function createStaffRig(): Promise<StaffRig> {
  const rig = await createRig();
  const mails: InviteMail[] = [];
  let failing = false;
  const accounts = createPostgresIdentityStore(rig.td.db);
  const staff = createStaffService({
    repository: createPostgresInvites(rig.td.db, rig.clock),
    directory: {
      // The identity module's own reading: a transaction of its own, so it must never run inside a store's.
      emailsOf: (ids) =>
        accounts.transaction(async (tx) => {
          const found = new Map<string, string>();
          for (const id of ids) {
            const account = await tx.accountById(id);
            if (account !== undefined) found.set(account.id, account.email);
          }
          return found;
        }),
    },
    mailer: {
      send(mail) {
        if (failing) return Promise.reject(new Error('mail down'));
        mails.push(mail);
        return Promise.resolve();
      },
    },
    links: { accept: (token) => `https://panel.test/#/invite/${token}` },
    clock: rig.clock,
  });
  return { rig, staff, mails, failMail: (on) => void (failing = on) };
}

/** An account with a chosen address (the stores kit seeds `<id>@seed.test`). */
export async function accountWithEmail(sr: StaffRig, email: string): Promise<Principal> {
  const id = randomUUID();
  await ensureAccount(sr.rig.td, id);
  await sr.rig.td.admin.query('UPDATE accounts SET email = $2 WHERE id = $1', [id, email]);
  return { kind: 'account', id };
}

export async function shopWithOwner(sr: StaffRig): Promise<{ owner: Principal; actor: Actor; storeId: string }> {
  const { owner, store } = await makeStore(sr.rig);
  return { owner, actor: ownerActor(owner, store.id), storeId: store.id };
}

/** The token a mail carries: the last path piece of its link. */
export function tokenOf(mail: InviteMail): string {
  return mail.link.slice(mail.link.lastIndexOf('/') + 1);
}
