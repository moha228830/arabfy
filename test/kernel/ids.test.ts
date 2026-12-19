import { describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { createUuidV7Generator, isUuidV7, newId, uuidV7Timestamp } from '../../src/kernel/ids.ts';

describe('uuid v7', () => {
  it('has version 7, RFC variant and lowercase hex shape', () => {
    const id = newId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(isUuidV7(id)).toBe(true);
  });

  it('embeds the clock time in the first 48 bits', () => {
    const clock = createFixedClock('2026-07-01T12:00:00.123Z');
    const gen = createUuidV7Generator(clock);
    expect(uuidV7Timestamp(gen())).toBe(Date.parse('2026-07-01T12:00:00.123Z'));
  });

  it('is strictly increasing within the same millisecond', () => {
    const gen = createUuidV7Generator(createFixedClock('2026-07-01T00:00:00.000Z'));
    const ids: string[] = [];
    for (let i = 0; i < 20000; i++) ids.push(gen());
    for (let i = 1; i < ids.length; i++) {
      expect((ids[i] ?? '') > (ids[i - 1] ?? '')).toBe(true);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('stays increasing when the clock steps backwards', () => {
    const clock = createFixedClock('2026-07-01T00:00:10.000Z');
    const gen = createUuidV7Generator(clock);
    const first = gen();
    clock.set('2026-07-01T00:00:05.000Z');
    const second = gen();
    expect(second > first).toBe(true);
  });

  it('sorts by time across milliseconds', () => {
    const clock = createFixedClock('2026-07-01T00:00:00.000Z');
    const gen = createUuidV7Generator(clock);
    const a = gen();
    clock.advance(1);
    const b = gen();
    expect(b > a).toBe(true);
  });

  it('validator rejects other versions and shapes', () => {
    expect(isUuidV7('550e8400-e29b-41d4-a716-446655440000')).toBe(false); // v4
    expect(isUuidV7('0190a5e0-0000-7000-c000-000000000000')).toBe(false); // bad variant
    expect(isUuidV7('not-a-uuid')).toBe(false);
    expect(isUuidV7('')).toBe(false);
    expect(isUuidV7('0190a5e0-0000-7000-8000-000000000000')).toBe(true);
    expect(isUuidV7('0190A5E0-0000-7000-8000-000000000000')).toBe(true);
  });
});
