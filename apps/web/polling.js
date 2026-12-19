/** Periodic reads never overlap. A failed read keeps the last confirmed view
 * and is retried next tick. Callers must check their owner after each await. */
export function pollEvery(task, intervalMs) {
  let running = false;
  return setInterval(() => {
    if (running) return;
    running = true;
    void Promise.resolve().then(task).catch(() => undefined).finally(() => { running = false; });
  }, intervalMs);
}

/** How long a project is waited on for its first preview before the idle backoff may apply again. */
export const PREVIEW_WAIT_MS = 5 * 60_000;

/**
 * Whether the editor's `/state` tick must stay at the live cadence.
 *
 * The idle backoff doubles the gap to sixteen seconds when no turn is running,
 * and a cold project that is only booting has no turn running: the poll that
 * should have caught `ready` slept through it and the owner had to refresh.
 * A preview that is not yet `ready` and not `failed` is work in flight.
 * Bounded, so a project that never gets a preview does not poll fast for ever.
 */
export function keepLiveCadence(busy, previewState, waitedMs) {
  if (busy === true) return true;
  const pending = previewState !== 'ready' && previewState !== 'failed';
  return pending && waitedMs < PREVIEW_WAIT_MS;
}
