// The one number of the per-store cap (spec 16, fair use): the same for every store, read from the settings.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';

describe('STORE_RENDERS_PER_SECOND', () => {
  it('has a default well above what one store asks of the server in the measured conditions, and takes the given value', () => {
    expect(loadConfig({}).fairUse.storeRendersPerSecond).toBe(60);
    expect(loadConfig({ STORE_RENDERS_PER_SECOND: '120' }).fairUse.storeRendersPerSecond).toBe(120);
  });

  it('refuses a value that is no positive whole number', () => {
    for (const bad of ['0', '-5', 'many', '2.5', '1000000']) expect(() => loadConfig({ STORE_RENDERS_PER_SECOND: bad }), bad).toThrow(/invalid configuration/u);
  });
});
