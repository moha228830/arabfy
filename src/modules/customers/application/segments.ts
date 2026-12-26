// The merchant's segments (spec 18.6): rules about customers, saved under a name.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { cleanSegmentName } from '../domain/input.ts';
import { parseRules, rulesToJson } from '../domain/segments.ts';
import type { SegmentView } from '../domain/types.ts';
import { asActor, knownId, type CustomersContext } from './context.ts';
import type { CustomersTx, SegmentRow } from './ports.ts';

export interface SegmentInput {
  readonly name: string;
  readonly rules: unknown;
}

async function viewOf(tx: CustomersTx, row: SegmentRow): Promise<SegmentView> {
  const rules = parseRules(row.rules);
  return { id: row.id, name: row.name, rules: rulesToJson(rules), members: await tx.countMembers(rules), createdAt: row.createdAt };
}

export function listSegments(ctx: CustomersContext, actor: Actor | undefined): Promise<readonly SegmentView[]> {
  return asActor(ctx, actor, 'read_customers', async (tx) => {
    const views: SegmentView[] = [];
    for (const row of await tx.segments()) views.push(await viewOf(tx, row));
    return views;
  });
}

export function createSegment(ctx: CustomersContext, actor: Actor | undefined, input: SegmentInput): Promise<SegmentView> {
  const name = cleanSegmentName(input.name);
  const rules = rulesToJson(parseRules(input.rules));
  return asActor(ctx, actor, 'write_customers', async (tx, _who, at) => viewOf(tx, await tx.insertSegment({ name, rules }, at)));
}

export function updateSegment(ctx: CustomersContext, actor: Actor | undefined, id: string, input: SegmentInput): Promise<SegmentView> {
  const name = cleanSegmentName(input.name);
  const rules = rulesToJson(parseRules(input.rules));
  return asActor(ctx, actor, 'write_customers', async (tx, _who, at) => {
    const segmentId = knownId(id, 'customers.segment_not_found');
    if (!(await tx.updateSegment(segmentId, { name, rules }, at))) throw new AppError('not_found', 'customers.segment_not_found');
    const row = await tx.segment(segmentId);
    if (row === undefined) throw new AppError('internal', 'customers.vanished');
    return viewOf(tx, row);
  });
}

export function deleteSegment(ctx: CustomersContext, actor: Actor | undefined, id: string): Promise<void> {
  return asActor(ctx, actor, 'write_customers', async (tx) => {
    if (!(await tx.deleteSegment(knownId(id, 'customers.segment_not_found')))) throw new AppError('not_found', 'customers.segment_not_found');
  });
}
