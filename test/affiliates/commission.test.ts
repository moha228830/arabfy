import { describe, expect, it } from 'vitest';
import { commissionOf, standing } from '../../src/modules/affiliates/index.ts';

const NOW = new Date('2026-03-20T00:00:00Z');
const base = { commissionMinor: 500n, paidMinor: 0n, completedAt: new Date('2026-03-01T00:00:00Z'), ended: false };

describe('commission arithmetic (AFF-3, AFF-4)', () => {
  it('rounds half up in minor units', () => {
    expect(commissionOf(1005n, '10', 'SAR')).toBe(101n);
    expect(commissionOf(1004n, '10', 'SAR')).toBe(100n);
    expect(commissionOf(3333n, '7.5', 'SAR')).toBe(250n);
    expect(commissionOf(0n, '10', 'SAR')).toBe(0n);
  });

  it('is pending until completed and past the window, then payable, then paid', () => {
    expect(standing({ ...base, completedAt: null }, 0, NOW).status).toBe('pending');
    expect(standing(base, 30, NOW).status).toBe('pending');
    expect(standing(base, 14, NOW)).toEqual({ status: 'payable', dueMinor: 500n });
    expect(standing({ ...base, paidMinor: 500n }, 14, NOW)).toEqual({ status: 'paid', dueMinor: 0n });
  });

  it('carries a refund after payment as a negative amount, and nothing for an order that ended unpaid', () => {
    expect(standing({ ...base, commissionMinor: 200n, paidMinor: 500n }, 14, NOW)).toEqual({ status: 'reversal', dueMinor: -300n });
    expect(standing({ ...base, commissionMinor: 0n, completedAt: null, ended: true }, 14, NOW)).toEqual({ status: 'none', dueMinor: 0n });
  });
});
