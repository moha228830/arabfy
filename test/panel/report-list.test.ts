// The reports hub offers only what the member may open (spec 18.10, 18.11): the visits report needs `read_traffic`,
// so a member who holds only the reports group never sees a link the server answers with 403.
import { describe, expect, it } from 'vitest';
import { reportsFor } from '../../apps/panel/src/screens/report-list.ts';

const keys = (role: 'owner' | 'staff', scopes: string[]): string[] => reportsFor({ role, scopes }, 's1').map((entry) => entry.key);

describe('the reports hub by permission', () => {
  it('gives the owner every report, the visits included', () => {
    expect(keys('owner', [])).toContain('traffic');
    expect(keys('owner', [])).toHaveLength(12);
  });

  it('leaves the visits out for a member with the reports group only', () => {
    expect(keys('staff', ['read_reports'])).not.toContain('traffic');
    expect(keys('staff', ['read_reports'])).toHaveLength(11);
  });

  it('shows only the visits to a member with the visits scope only', () => {
    expect(keys('staff', ['read_traffic'])).toEqual(['traffic']);
  });
});
