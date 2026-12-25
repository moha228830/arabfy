// Pausing the store (UI-16): for a while customers see that the store is closed for now and cannot order, and
// resuming brings it back as it was. It is the owner's, asks first, and is not closing the store: no deletion starts.
import type { ReactElement } from 'react';
import { usePanel, useStore } from '../ui/context.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

export function PauseCard(): ReactElement | null {
  const { api, tr, notify, refreshStores } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  if (store.role !== 'owner') return null;

  async function change(pausing: boolean): Promise<void> {
    if (pausing && !(await confirm.ask(tr('pause.confirm'), tr('pause.do')))) return;
    const done = await action.run(async () => (pausing ? api.stores.pause(store.id) : api.stores.resume(store.id)));
    if (done === undefined) return;
    refreshStores?.();
    notify(tr(pausing ? 'pause.paused' : 'pause.resumed'));
  }

  const live = store.status === 'active';
  return (
    <section className="card" aria-labelledby="pause-title">
      <h2 id="pause-title">{tr('pause.title')}</h2>
      <p className="hint">{tr('pause.hint')}</p>
      {store.paused ? <p role="status">{tr('pause.state')}</p> : null}
      {!live && !store.paused ? <p className="hint">{tr('pause.notactive')}</p> : null}
      <ErrorNotice error={action.error} />
      <button type="button" className="bordered" disabled={action.busy || (!live && !store.paused)} onClick={() => void change(!store.paused)}>
        {tr(store.paused ? 'pause.undo' : 'pause.do')}
      </button>
      {confirm.dialog}
    </section>
  );
}
