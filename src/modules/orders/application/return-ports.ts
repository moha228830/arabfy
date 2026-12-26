// What the returns use cases need from storage (spec 18.7), inside the one transaction of the order's store.
import type { Disposition, ReturnView } from '../domain/returns.ts';
import type { Who } from '../domain/types.ts';

export interface NewReturnRequest {
  readonly id: string;
  readonly orderId: string;
  readonly reason: string;
  readonly refundShippingMinor: bigint;
  readonly lines: readonly { readonly orderLineId: string; readonly quantity: number }[];
}

export interface ReceivedLine {
  readonly orderLineId: string;
  readonly receivedQuantity: number;
  readonly disposition: Disposition;
  readonly refundMinor: bigint;
}

export interface ReturnStore {
  /** The returns of the order with their lines, oldest first. */
  returnsOf(orderId: string): Promise<readonly ReturnView[]>;
  insertReturn(input: NewReturnRequest, who: Who): Promise<void>;
  decideReturn(returnId: string, decision: 'approved' | 'refused', note: string): Promise<void>;
  /** Writes what came back, then the return as received, with the refund that paid it (null when nothing was owed). */
  receiveReturn(returnId: string, lines: readonly ReceivedLine[], refund: { readonly refundId: string; readonly refundedMinor: bigint } | null): Promise<void>;
}
