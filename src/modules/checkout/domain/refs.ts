// Small shared shapes of the checkout domain: ids as the outside world writes them.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Whether `value` is written as a UUID. An id that is not one names nothing, so it is "unknown", never a database error. */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/** What the shopper typed into a coupon box: trimmed, and blank means no coupon at all. */
export function typedCouponCode(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}
