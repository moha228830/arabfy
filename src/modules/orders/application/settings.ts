// The merchant's order settings and the block list (spec 10.2). A new timeout reaches new
// orders only: each order keeps the deadline it was made with.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { normalizePhoneFor } from '../../../kernel/phone.ts';
import { TIMEOUT_HOURS, type BlockedPhone, type OrderSettings } from '../domain/types.ts';
import { asActor, isUuid, type OrdersContext } from './context.ts';

export function getSettings(ctx: OrdersContext, actor: Actor | undefined): Promise<OrderSettings> {
  return asActor(ctx, actor, 'read_settings', (tx) => tx.settings());
}

export type SettingsPatch = Partial<OrderSettings>;

export async function updateSettings(ctx: OrdersContext, actor: Actor | undefined, patch: SettingsPatch): Promise<OrderSettings> {
  const hours = patch.confirmTimeoutHours;
  if (hours !== undefined && (!Number.isInteger(hours) || hours < TIMEOUT_HOURS.min || hours > TIMEOUT_HOURS.max)) throw new AppError('invalid', 'orders.timeout_invalid');
  const cap = patch.lineQuantityCap;
  if (cap !== undefined && (!Number.isInteger(cap) || cap < 1 || cap > 1000)) throw new AppError('invalid', 'orders.cap_invalid');
  for (const text of [patch.manualPaymentInstructions, patch.manualPaymentInstructionsEn]) if (text !== undefined && text.length > 2000) throw new AppError('invalid', 'orders.text_too_long');
  return asActor(ctx, actor, 'write_settings', async (tx) => {
    let clean: Partial<OrderSettings> = { ...patch };
    if (patch.whatsappNumber !== undefined) {
      const number = patch.whatsappNumber.trim() === '' ? '' : normalizePhoneFor(patch.whatsappNumber, await tx.currency());
      if (number === null) throw new AppError('invalid', 'orders.phone_invalid');
      clean = { ...clean, whatsappNumber: number };
    }
    const next = { ...(await tx.settings()), ...clean };
    if (next.whatsappButton && next.whatsappNumber === '') throw new AppError('invalid', 'orders.whatsapp_number_required');
    return tx.saveSettings(clean);
  });
}

export function listBlocked(ctx: OrdersContext, actor: Actor | undefined): Promise<readonly BlockedPhone[]> {
  return asActor(ctx, actor, 'read_customers', (tx) => tx.blocked());
}

export async function blockPhone(ctx: OrdersContext, actor: Actor | undefined, input: { readonly phone: string; readonly reason?: string | undefined }): Promise<BlockedPhone> {
  const reason = (input.reason ?? '').trim();
  if (reason.length > 300) throw new AppError('invalid', 'orders.text_too_long');
  return asActor(ctx, actor, 'write_customers', async (tx) => {
    const phone = normalizePhoneFor(input.phone, await tx.currency());
    if (phone === null) throw new AppError('invalid', 'orders.phone_invalid');
    return tx.block({ id: ctx.newId(), phone, reason });
  });
}

export function unblockPhone(ctx: OrdersContext, actor: Actor | undefined, entryId: string): Promise<void> {
  return asActor(ctx, actor, 'write_customers', async (tx) => {
    if (!isUuid(entryId) || !(await tx.unblock(entryId.toLowerCase()))) throw new AppError('not_found', 'orders.block_not_found');
  });
}
