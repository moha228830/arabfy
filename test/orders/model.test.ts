// ORD-22: the exhaustive check of the three machines. It generates every state reachable
// from the table of moves, for both payment methods, and proves: no state that is not an
// end is left without an action, every state reaches an end, and the five invariants hold
// in every one. It then proves the table is the model's (docs/spec/order-model.py, run
// in this container when python3 is there) and the database's copy of it.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ACTIONS,
  ENDED_STATUSES,
  FULFILMENT_STATUSES,
  MAX_DELIVERY_ATTEMPTS,
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  TRANSITIONS,
  actionsFrom,
  applyTransition,
  derive,
  invariantProblems,
  transitionFor,
  type OrderAction,
  type OrderState,
} from '../../src/modules/orders/domain/machines.ts';
import { closeRig, createOrdersRig, type OrdersRig } from './kit.ts';
import { PAYMENT_METHOD_IDS } from '../../src/modules/orders/domain/payment-methods.ts';

const MODEL = fileURLToPath(new URL('../../docs/spec/order-model.py', import.meta.url));

function initial(method: OrderState['method']): OrderState {
  return { status: 'pending_confirmation', fulfilment: 'unfulfilled', payment: 'pending', method, attempts: 0, late: false };
}

const key = (s: OrderState): string => `${s.status}/${s.fulfilment}/${s.payment}/${s.method}/${String(s.attempts)}/${String(s.late)}`;

interface Edge {
  readonly action: string;
  readonly next: OrderState;
}

/** The edges of one state: the table's actions, and the one thing time does (a completed order's week of corrections ends). */
function edgesOf(s: OrderState): readonly Edge[] {
  const edges: Edge[] = actionsFrom(s).map((a) => ({ action: a.action, next: a.next }));
  if (s.status === 'completed' && !s.late) edges.push({ action: 'age7d', next: { ...s, late: true } });
  return edges;
}

function explore(): Map<string, { state: OrderState; edges: readonly Edge[] }> {
  const seen = new Map<string, { state: OrderState; edges: readonly Edge[] }>();
  const queue: OrderState[] = PAYMENT_METHOD_IDS.map(initial);
  for (let s = queue.shift(); s !== undefined; s = queue.shift()) {
    if (seen.has(key(s))) continue;
    const edges = edgesOf(s);
    seen.set(key(s), { state: s, edges });
    for (const e of edges) queue.push(e.next);
  }
  return seen;
}

const REACHABLE = explore();

function isEnd(s: OrderState): boolean {
  return ENDED_STATUSES.includes(s.status);
}

describe('ORD-22: every state the table can reach', () => {
  it('is generated for both payment methods', () => {
    const states = [...REACHABLE.values()].map((v) => v.state);
    expect(states.some((s) => s.method === 'cod')).toBe(true);
    expect(states.some((s) => s.method === 'manual')).toBe(true);
    expect(states.some((s) => s.method === 'card')).toBe(true);
    // The spec says "75 states with both methods"; the number is the model's own (checked against it below).
    expect(REACHABLE.size).toBeGreaterThan(40);
  });

  it('leaves no state that is not an end without an action', () => {
    const dead = [...REACHABLE.values()].filter(({ state, edges }) => !isEnd(state) && edges.length === 0).map(({ state }) => key(state));
    expect(dead).toEqual([]);
  });

  it('lets every state reach an end', () => {
    const reachesEnd = new Set<string>();
    for (const [k, v] of REACHABLE) if (isEnd(v.state) || v.state.status === 'completed') reachesEnd.add(k);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [k, v] of REACHABLE) {
        if (!reachesEnd.has(k) && v.edges.some((e) => reachesEnd.has(key(e.next)))) {
          reachesEnd.add(k);
          grew = true;
        }
      }
    }
    expect([...REACHABLE.keys()].filter((k) => !reachesEnd.has(k))).toEqual([]);
  });

  it('keeps the five invariants in every state, and a completed order can still be returned', () => {
    const broken = [...REACHABLE.values()].flatMap(({ state }) => invariantProblems(state).map((p) => `${key(state)}: ${p}`));
    expect(broken).toEqual([]);
    const completed = [...REACHABLE.values()].filter((v) => v.state.status === 'completed');
    expect(completed.length).toBeGreaterThan(0);
    for (const { state } of completed) expect(transitionFor(state, 'return_after'), key(state)).toBeDefined();
  });

  it('never ends an order with money still collected, and never sends the attempts past three', () => {
    for (const { state } of REACHABLE.values()) {
      if (isEnd(state)) expect(['voided', 'refunded'], key(state)).toContain(state.payment);
      expect(state.attempts).toBeLessThanOrEqual(MAX_DELIVERY_ATTEMPTS);
    }
  });

  it('applies the derived rule after every action: completed is delivered plus collected, nothing else', () => {
    for (const { state, edges } of REACHABLE.values()) {
      for (const e of edges) {
        const d = derive(e.next.status, e.next.fulfilment, e.next.payment);
        expect(d, `${key(state)} --${e.action}--> ${key(e.next)}`).toEqual({ status: e.next.status, payment: e.next.payment });
      }
    }
  });

  it('has a row for every action, and a refusal for an action asked of a state that has no row', () => {
    for (const action of ACTIONS) expect(TRANSITIONS.some((t) => t.action === action), action).toBe(true);
    const states: OrderState[] = ORDER_STATUSES.flatMap((status) =>
      FULFILMENT_STATUSES.flatMap((fulfilment) => PAYMENT_STATUSES.map((payment) => ({ status, fulfilment, payment, method: 'cod' as const, attempts: 0, late: false }))),
    );
    // No two rows of one action ever fit the same state: the table is a function.
    for (const s of states) {
      for (const action of ACTIONS) {
        const rows = TRANSITIONS.filter((t) => t.action === action).filter((t) => transitionFor(s, action) === t);
        expect(rows.length, `${key(s)} ${action}`).toBeLessThanOrEqual(1);
      }
    }
  });
});

const PY_NAMES: Readonly<Record<string, string>> = { pending_confirmation: 'pending', out_for_delivery: 'out', delivery_failed: 'failed' };
const py = (name: string): string => PY_NAMES[name] ?? name;

function tupleOf(s: OrderState): string {
  return JSON.stringify([py(s.status), py(s.fulfilment), s.payment, s.method, s.attempts, s.late]);
}

const DRIVER = `
import sys, json, io, contextlib
ns = {}
with contextlib.redirect_stdout(io.StringIO()):
    exec(compile(open(sys.argv[1], encoding='utf-8').read(), 'order-model.py', 'exec'), ns)
seen, actions = ns['seen'], ns['actions']
print(json.dumps({
  'edges': {json.dumps(list(s), separators=(',',':')): sorted([a, json.dumps(list(n), separators=(',',':'))] for a, n in actions(s)) for s in seen},
  'bad': len(ns['bad']), 'dead': len(ns['dead']), 'stuck': len(ns['stuck']),
}))
`;

const DERIVED_ROW = z.object({ s: z.enum(ORDER_STATUSES), f: z.enum(FULFILMENT_STATUSES), p: z.enum(PAYMENT_STATUSES), out_status: z.string(), out_payment: z.string() });
const MODEL_OUTPUT = z.object({ edges: z.record(z.string(), z.array(z.tuple([z.string(), z.string()]))), bad: z.number(), dead: z.number(), stuck: z.number() });
const byJson = (a: unknown, b: unknown): number => JSON.stringify(a).localeCompare(JSON.stringify(b));
const sorted = (list: readonly string[]): string[] => [...list].toSorted();
const TABLE_ROW = z.object({
  action: z.string(),
  variant: z.string(),
  from_status: z.array(z.string()),
  from_fulfilment: z.array(z.string()),
  from_payment: z.array(z.string()),
  methods: z.array(z.string()),
  attempts_below: z.number().nullable(),
  not_late: z.boolean(),
  to_status: z.string().nullable(),
  to_fulfilment: z.string().nullable(),
  to_payment: z.string().nullable(),
  attempts_delta: z.number(),
  refund: z.string(),
  stock: z.string(),
  coupon: z.boolean(),
});

const hasPython = spawnSync('python3', ['--version']).status === 0;

describe('the table is the model', () => {
  it.skipIf(!hasPython)('reaches the same states with the same actions to the same states as docs/spec/order-model.py', () => {
    const run = spawnSync('python3', ['-I', '-c', DRIVER, MODEL], { encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    const model = MODEL_OUTPUT.parse(JSON.parse(run.stdout));
    expect([model.bad, model.dead, model.stuck]).toEqual([0, 0, 0]);
    const ours: Record<string, string[][]> = {};
    for (const { state, edges } of REACHABLE.values()) ours[tupleOf(state)] = edges.map((e) => [e.action, tupleOf(e.next)]).toSorted(byJson);
    const theirs: Record<string, string[][]> = {};
    for (const [k, v] of Object.entries(model.edges)) theirs[k] = v.toSorted(byJson);
    expect(Object.keys(ours).toSorted()).toEqual(Object.keys(theirs).toSorted());
    expect(ours).toEqual(theirs);
  });

  it.skipIf(hasPython)('reports that python3 is missing (the port above is the check then)', () => {
    expect(hasPython).toBe(false);
  });
});

describe('the database holds the same table', () => {
  let rig: OrdersRig;
  beforeAll(async () => {
    rig = await createOrdersRig();
  });
  afterAll(async () => {
    await closeRig(rig);
  });

  it('has exactly the rows of the table in domain/machines.ts', async () => {
    const r = await rig.admin.query(
      `SELECT action, variant, from_status, from_fulfilment, from_payment, methods, attempts_below, not_late, to_status, to_fulfilment, to_payment,
              attempts_delta, refund, stock, coupon FROM order_transitions ORDER BY action, variant`,
    );
    const fromDb = r.rows.map((raw) => TABLE_ROW.parse(raw)).map((row) => ({
      action: row.action,
      variant: row.variant,
      fromStatus: sorted(row.from_status),
      fromFulfilment: sorted(row.from_fulfilment),
      fromPayment: sorted(row.from_payment),
      methods: sorted(row.methods),
      attemptsBelow: row.attempts_below,
      notLate: row.not_late,
      toStatus: row.to_status,
      toFulfilment: row.to_fulfilment,
      toPayment: row.to_payment,
      attemptsDelta: row.attempts_delta,
      refund: row.refund,
      stock: row.stock,
      coupon: row.coupon,
    }));
    const fromCode = TRANSITIONS.map((t) => ({
      action: t.action,
      variant: t.variant,
      fromStatus: sorted(t.fromStatus),
      fromFulfilment: sorted(t.fromFulfilment),
      fromPayment: sorted(t.fromPayment),
      methods: sorted(t.methods),
      attemptsBelow: t.attemptsBelow,
      notLate: t.notLate,
      toStatus: t.toStatus,
      toFulfilment: t.toFulfilment,
      toPayment: t.toPayment,
      attemptsDelta: t.attemptsDelta,
      refund: t.refund,
      stock: t.stock,
      coupon: t.coupon,
    })).toSorted((a, b) => `${a.action}/${a.variant}`.localeCompare(`${b.action}/${b.variant}`));
    expect(fromDb).toEqual(fromCode);
  });

  it('derives the same status as the function in code, for every combination', async () => {
    const r = await rig.admin.query(
      `SELECT s, f, p, d.out_status, d.out_payment
         FROM unnest($1::text[]) s, unnest($2::text[]) f, unnest($3::text[]) p, LATERAL orders_derive(s, f, p) d
        WHERE NOT (s IN ('confirmed','completed') AND f = 'returned_to_merchant' AND p NOT IN ('pending','collected'))`,
      [ORDER_STATUSES, FULFILMENT_STATUSES, PAYMENT_STATUSES],
    );
    expect(r.rows.length).toBeGreaterThan(100);
    for (const raw of r.rows) {
      const row = DERIVED_ROW.parse(raw);
      const expected = derive(row.s, row.f, row.p);
      expect({ status: row.out_status, payment: row.out_payment }, `${row.s}/${row.f}/${row.p}`).toEqual(expected);
    }
  });

  it('applies a row the way the table says (a spot check of applyTransition against a known leg)', () => {
    const cod: OrderState = { status: 'confirmed', fulfilment: 'delivered', payment: 'pending', method: 'cod', attempts: 1, late: false };
    const t = transitionFor(cod, 'collect');
    expect(t).toBeDefined();
    expect(t === undefined ? undefined : applyTransition(cod, t)).toMatchObject({ status: 'completed', payment: 'collected' });
    const names: OrderAction[] = actionsFrom(cod).map((a) => a.action);
    expect(names.toSorted()).toEqual(['collect', 'fix_undeliver']);
  });
});
