// Erasing a shopper (spec 17, SEC-10): the merchant, asked to, replaces the name, the
// phone, the e-mail and the address in every order a number placed with a value that
// names nobody, and the amounts, the lines and the history stay. The number is the key
// because a shopper has no account. The block list entry and the returns count that
// name the number go with it. The audit line says that it happened and how many
// orders it reached, and nothing of the shopper.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { normalizePhoneFor } from '../../../kernel/phone.ts';
import { asActor, type OrdersContext } from './context.ts';

export interface ErasureResult {
  readonly orders: number;
}

export function eraseShopper(ctx: OrdersContext, actor: Actor | undefined, input: { readonly phone: string }): Promise<ErasureResult> {
  return asActor(ctx, actor, 'write_customers', async (tx, who) => {
    const phone = normalizePhoneFor(input.phone, await tx.currency());
    if (phone === null) throw new AppError('invalid', 'orders.phone_invalid');
    const orders = await tx.eraseShopper({ phone, auditId: ctx.newId(), who: { kind: who.kind, id: who.id } });
    return { orders };
  });
}
