// The ZATCA state of each document in a list (spec 18.9): one request for the documents on the screen, and a word in each row. A store with no
// unit has no state to show, and the column does not appear.
import type { ReactElement } from 'react';
import type { Status } from '../api/einvoice-api.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { useLoad } from '../ui/use-load.ts';

export type StatusMap = Readonly<Record<string, Status>> | undefined;

/** The states of these documents, or undefined while they load, when the store has no unit, or when it cannot be asked. */
export function useZatcaStates(kind: 'invoice' | 'credit_note', ids: readonly string[]): StatusMap {
  const { api } = usePanel();
  const store = useStore();
  const asked = ids.slice(0, 100);
  const loader = useLoad<StatusMap>(async () => {
    if (asked.length === 0) return undefined;
    const unit = await api.einvoice.unit(store.id).catch(() => undefined);
    if (unit === undefined || unit.unit === null) return undefined;
    return api.einvoice.statuses(store.id, kind, asked).catch(() => undefined);
  }, `${store.id}:${kind}:${asked.join(',')}`);
  return loader.load.state === 'ready' ? loader.load.data : undefined;
}

export function ZatcaStateCell({ states, id }: { readonly states: StatusMap; readonly id: string }): ReactElement {
  const { tr } = usePanel();
  const status = states?.[id];
  if (status === undefined) return <td />;
  return (
    <td data-zatca-state={status.overdue ? 'overdue' : status.state}>
      <span className={`pill ${status.state === 'rejected' || status.overdue ? 'warn' : ''}`}>{tr(status.overdue ? 'zatca.doc.overdue' : `zatca.doc.${status.state}`)}</span>
    </td>
  );
}
