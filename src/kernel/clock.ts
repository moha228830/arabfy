// Code asks a Clock for the time instead of calling `new Date()`, so tests can
// stand still or move time on purpose.

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export interface FixedClock extends Clock {
  set(to: Date | string): void;
  advance(milliseconds: number): void;
}

function toDate(value: Date | string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError('invalid date for clock');
  return date;
}

export function createFixedClock(start: Date | string): FixedClock {
  let current = toDate(start).getTime();
  return {
    // A fresh Date each call: a caller mutating it cannot move the clock.
    now: () => new Date(current),
    set: (to) => {
      current = toDate(to).getTime();
    },
    advance: (milliseconds) => {
      current += milliseconds;
    },
  };
}
