// The life of an app in one store (spec 18.4, APP-2): installed, configured (every required field given), enabled (the
// provider accepted the keys), paused (no new work; what was started is still heard), removed. The moves are listed here and
// nowhere else; the database holds the same list as a check on the state column.
export const APP_STATES = ['installed', 'configured', 'enabled', 'paused', 'removed'] as const;
export type AppState = (typeof APP_STATES)[number];

export const APP_STEPS = ['configure', 'enable', 'pause', 'resume', 'remove'] as const;
export type AppStep = (typeof APP_STEPS)[number];

const MOVES: Readonly<Record<AppStep, { readonly from: readonly AppState[]; readonly to: AppState }>> = {
  // Saving the settings again of an app already configured, enabled or paused keeps its state (a key is rotated).
  configure: { from: ['installed', 'configured'], to: 'configured' },
  enable: { from: ['configured'], to: 'enabled' },
  pause: { from: ['enabled'], to: 'paused' },
  resume: { from: ['paused'], to: 'enabled' },
  // An enabled app is paused first: a paused app takes no new work, so what removal checks cannot grow while it checks.
  remove: { from: ['installed', 'configured', 'paused'], to: 'removed' },
};

export function parseState(value: string): AppState {
  const found = APP_STATES.find((s) => s === value);
  if (found === undefined) throw new RangeError('an install with a state nobody knows');
  return found;
}

/** The state after the step, or undefined when the app is not in a state the step starts from. */
export function stateAfter(step: AppStep, from: AppState): AppState | undefined {
  const move = MOVES[step];
  return move.from.includes(from) ? move.to : undefined;
}

/** Whether new work (a payment to start) may go to the app. */
export const takesNewWork = (state: AppState): boolean => state === 'enabled';

/** Whether the app still hears about what it started and gives money back. */
export const finishesOldWork = (state: AppState): boolean => state === 'enabled' || state === 'paused';

/** Whether settings may be saved again (the keys rotated) in this state. */
export const canReconfigure = (state: AppState): boolean => state === 'installed' || state === 'configured' || state === 'enabled' || state === 'paused';
