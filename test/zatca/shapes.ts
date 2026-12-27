// The shapes the e-invoicing tests read answers in: a body that is not of the shape fails the test where it is read, with zod's own words.
import { z } from 'zod';

export const SUBMISSIONS = z.object({ items: z.array(z.object({ documentId: z.string(), state: z.string() })) });
export const STATUSES = z.record(z.string(), z.object({ state: z.string() }));
export const INVOICE_QR = z.object({ qr: z.object({ payload: z.string(), svg: z.string().optional() }), totalMinor: z.string().optional() });
export const CSR_BODY = z.object({ csr: z.string() });

export const parse = <S extends z.ZodType>(schema: S, value: unknown): z.infer<S> => schema.parse(value);
