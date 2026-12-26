// The shapes of the m22 catalog routes (spec 18.5) as the panel reads them: add-ons, custom fields, the stock history.
import './zod-setup.ts';
import { z } from 'zod';

export const AddonOption = z.object({ id: z.string(), nameAr: z.string(), nameEn: z.string(), priceDeltaMinor: z.string() });
export type AddonOption = z.infer<typeof AddonOption>;

export const AddonGroup = z.object({ id: z.string(), nameAr: z.string(), nameEn: z.string(), minChoices: z.number(), maxChoices: z.number(), required: z.boolean(), options: z.array(AddonOption) });
export type AddonGroup = z.infer<typeof AddonGroup>;

/** A group as sent back: an id the server gave keeps the choices of carts that hold it; a missing one is new. */
export interface AddonGroupBody {
  readonly id?: string | null;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly minChoices: number;
  readonly maxChoices: number;
  readonly options: readonly { readonly id?: string | null; readonly nameAr: string; readonly nameEn: string; readonly priceDeltaMinor: string }[];
}

export const FIELD_TYPES = ['text', 'number', 'boolean', 'choice', 'date'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FieldChoice = z.object({ value: z.string(), ar: z.string(), en: z.string() });
export type FieldChoice = z.infer<typeof FieldChoice>;

export const FieldDef = z.object({
  id: z.string(),
  collectionId: z.string(),
  key: z.string(),
  position: z.number(),
  nameAr: z.string(),
  nameEn: z.string(),
  type: z.enum(FIELD_TYPES),
  choices: z.array(FieldChoice),
  filterable: z.boolean(),
});
export type FieldDef = z.infer<typeof FieldDef>;

export const FieldValue = z.object({ defId: z.string(), key: z.string(), type: z.enum(FIELD_TYPES), value: z.union([z.string(), z.boolean()]) });
export type FieldValue = z.infer<typeof FieldValue>;

export const StockMovement = z.object({
  id: z.string(),
  at: z.string(),
  reason: z.string(),
  delta: z.number(),
  availableAfter: z.number(),
  locationId: z.string(),
  orderId: z.string().nullable(),
  orderNumber: z.number().nullable(),
  refundId: z.string().nullable(),
  actorKind: z.string(),
  actorId: z.string(),
});
export type StockMovement = z.infer<typeof StockMovement>;

export const MovementPage = z.object({ items: z.array(StockMovement), limit: z.number(), next: z.string().nullable() });
export type MovementPage = z.infer<typeof MovementPage>;

/** A smart collection's rule (spec 18.5), as the server keeps it. */
export type SmartRule =
  | { readonly field: 'tag'; readonly value: string }
  | { readonly field: 'brand'; readonly value: string }
  | { readonly field: 'price'; readonly op: 'gte' | 'lte'; readonly value: string }
  | { readonly field: 'in_stock'; readonly value: boolean }
  | { readonly field: 'custom'; readonly def: string; readonly op: 'eq' | 'gte' | 'lte'; readonly value: string | number | boolean };

export const Conditions = z.object({ match: z.enum(['all', 'any']), rules: z.array(z.record(z.string(), z.unknown())) });
export type Conditions = z.infer<typeof Conditions>;
