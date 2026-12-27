// KEY-12 and WHK-13 (spec 18.12): what the panel offers is what the server accepts.
import { describe, expect, it } from 'vitest';
import { KEY_RESOURCES, WEBHOOK_TOPICS } from '../../apps/panel/src/lib/developers.ts';
import { KEY_SCOPES } from '../../src/kernel/permissions.ts';
import { TOPIC_NAMES } from '../../src/modules/developers/index.ts';

describe('the panel’s lists', () => {
  it('offer every permission a key may hold, and no other', () => {
    const offered = KEY_RESOURCES.flatMap((r) => (r.write ? [`read_${r.name}`, `write_${r.name}`] : [`read_${r.name}`]));
    expect(offered.toSorted()).toEqual([...KEY_SCOPES].toSorted());
  });

  it('offer every webhook topic, and no other', () => {
    expect([...WEBHOOK_TOPICS]).toEqual([...TOPIC_NAMES]);
  });
});
