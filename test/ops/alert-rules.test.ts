// OBS-4 (spec 18, 18.1): the alert rules in ops/alerts/ are well formed, every alert the spec lists has a rule with its
// threshold, every rule points at a metric that exists (the program's own registry, or a named exporter), and every
// rule has a runbook that exists. There is no promtool here, so the shape is checked by hand.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { createMetrics } from '../../src/kernel/observability/metrics.ts';

const root = new URL('../../', import.meta.url);
const path = (relative: string): string => fileURLToPath(new URL(relative, root));
const RULES_DIR = path('ops/alerts/');

const RuleSchema = z.object({
  alert: z.string(),
  expr: z.string(),
  for: z.string(),
  labels: z.record(z.string(), z.string()),
  annotations: z.record(z.string(), z.string()),
});
const RuleFileSchema = z.object({ groups: z.array(z.object({ name: z.string(), rules: z.array(RuleSchema).min(1) })).min(1) });
type Rule = z.infer<typeof RuleSchema>;

const files = existsSync(RULES_DIR) ? readdirSync(RULES_DIR).filter((f) => /\.ya?ml$/u.test(f)).toSorted() : [];
const parsed = files.map((file) => ({ file, result: RuleFileSchema.safeParse(parse(readFileSync(`${RULES_DIR}${file}`, 'utf8'))) }));
const rules: { readonly file: string; readonly rule: Rule }[] = parsed.flatMap(({ file, result }) => (result.success ? result.data.groups.flatMap((group) => group.rules.map((rule) => ({ file, rule }))) : []));
const byName = new Map(rules.map(({ rule }) => [rule.alert, rule]));

/** What each alert of the spec is called here, with the line it answers and the threshold it must carry. */
const SPEC_ALERTS: readonly { readonly alert: string; readonly spec: string; readonly for: string; readonly severity: string; readonly expr: readonly string[] }[] = [
  { alert: 'StorefrontErrorRateHigh', spec: '18.1: storefront 5xx above 1% for 5 min', for: '5m', severity: 'critical', expr: ['0.01', '5xx', 'storefront'] },
  { alert: 'PageLatencyHigh', spec: '18.1: page p95 above 200 ms for 10 min', for: '10m', severity: 'warning', expr: ['0.95', '> 0.2', 'storefront'] },
  { alert: 'OrderCreateLatencyHigh', spec: '18.1: order creation p95 above 400 ms for 10 min', for: '10m', severity: 'warning', expr: ['0.95', '> 0.4', '/c/:token'] },
  { alert: 'OrderCreateErrorsHigh', spec: '18: order creation errors above 2% for 5 min', for: '5m', severity: 'critical', expr: ['0.02', '5xx', '/c/:token'] },
  { alert: 'ReadyzFailing', spec: '18.1: /readyz failing for 2 min', for: '2m', severity: 'critical', expr: ['probe_success', '== 0'] },
  { alert: 'OutboxLate', spec: '18: outbox more than 5 minutes late', for: '1m', severity: 'critical', expr: ['outbox_oldest_event_age_seconds', '> 300'] },
  { alert: 'OutboxBacklog', spec: '18.1: oldest outbox event above 120 s', for: '1m', severity: 'warning', expr: ['outbox_oldest_event_age_seconds', '> 120'] },
  { alert: 'DbPoolWaiting', spec: '18.1: callers waiting for a connection for 2 min', for: '2m', severity: 'warning', expr: ['db_pool_waiting_requests', '> 0'] },
  { alert: 'EventLoopLagHigh', spec: '18.1: event loop lag p99 above 200 ms', for: '5m', severity: 'warning', expr: ['nodejs_eventloop_lag_p99_seconds', '> 0.2'] },
  { alert: 'JobStalled', spec: '18.1: a job whose last success is older than 3 intervals', for: '1m', severity: 'critical', expr: ['job_last_success_timestamp_seconds', '3 *', 'job_interval_seconds'] },
  { alert: 'BuildJobTimedOut', spec: '18: a build job past its time limit', for: '0m', severity: 'warning', expr: ['build_jobs_by_state', 'timed_out'] },
  { alert: 'BuildSuccessLow', spec: '18: build success rate under 90%', for: '5m', severity: 'critical', expr: ['build_success_ratio', '< 0.9'] },
  { alert: 'AiDailyCostNearCap', spec: '18: daily cost at 80% of the breaker', for: '5m', severity: 'warning', expr: ['ai_spend_today_usd', '0.8 *', 'ai_daily_cap_usd'] },
  { alert: 'DiskUsageHigh', spec: '18.1: disk above 80%', for: '10m', severity: 'warning', expr: ['node_filesystem_avail_bytes', '> 0.8'] },
  { alert: 'BackupStale', spec: '18: a failed backup, or none newer than 26 h', for: '5m', severity: 'critical', expr: ['arabfy_backup_last_success_timestamp_seconds', '26 * 3600'] },
  { alert: 'RestoreDrillFailed', spec: '18: a failed restore drill', for: '0m', severity: 'critical', expr: ['arabfy_restore_drill_success', '== 0'] },
];

/** Metrics another program writes, named so a typo in a rule cannot hide behind "it is external". */
const EXPORTERS: Readonly<Record<string, readonly string[]>> = {
  blackbox: ['probe_success'],
  node: ['node_filesystem_avail_bytes', 'node_filesystem_size_bytes'],
  'node-textfile': ['arabfy_backup_last_success_timestamp_seconds', 'arabfy_restore_drill_success'],
};

const PROMQL_WORDS = new Set(['by', 'without', 'on', 'ignoring', 'group_left', 'group_right', 'and', 'or', 'unless', 'bool', 'offset']);

/** The metric names a PromQL expression reads: what is left after labels, strings, durations, grouping and functions go. */
export function metricsOf(expr: string): string[] {
  const bare = expr
    .replaceAll(/"(?:[^"\\]|\\.)*"/gu, '""')
    .replaceAll(/\{[^}]*\}/gu, '')
    .replaceAll(/\[[^\]]*\]/gu, '')
    .replaceAll(/\b(?:by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)/gu, ' ');
  const names = [...bare.matchAll(/[a-zA-Z_:][a-zA-Z0-9_:]*(?!\w)(?!\s*\()/gu)].map((m) => m[0]);
  return [...new Set(names.filter((name) => !PROMQL_WORDS.has(name)))];
}

async function registryNames(): Promise<Set<string>> {
  const text = await createMetrics().render();
  const names = new Set<string>();
  for (const m of text.matchAll(/^# TYPE (\S+) (\w+)$/gmu)) {
    const [, name = '', type = ''] = m;
    names.add(name);
    if (type === 'histogram') for (const suffix of ['_bucket', '_sum', '_count']) names.add(`${name}${suffix}`);
    if (type === 'summary') for (const suffix of ['_sum', '_count']) names.add(`${name}${suffix}`);
  }
  return names;
}

describe('the rule files', () => {
  it('exist and parse as Prometheus rule groups', () => {
    expect(files.length).toBeGreaterThan(0);
    for (const { file, result } of parsed) expect(result.success ? '' : result.error.message, file).toBe('');
  });

  it('give every rule a unique CamelCase name, an expression, a wait, a severity and a summary', () => {
    const seen = new Set<string>();
    for (const { file, rule } of rules) {
      const name = rule.alert;
      expect(name, file).toMatch(/^[A-Z][A-Za-z0-9]+$/u);
      expect(seen.has(name), `${name} twice`).toBe(false);
      seen.add(name);
      const expr = rule.expr;
      for (const [open, close] of [['(', ')'], ['{', '}'], ['[', ']']] as const) expect(expr.split(open).length, `${name}: ${open}${close} unbalanced`).toBe(expr.split(close).length);
      expect(rule.for, name).toMatch(/^\d+[smh]$/u);
      expect(['warning', 'critical'], name).toContain(rule.labels['severity']);
      expect(rule.annotations['summary'] ?? '', name).not.toBe('');
    }
  });

  it('point each rule at a runbook that exists and names the alert', () => {
    for (const { rule } of rules) {
      const name = rule.alert;
      const [file = '', anchor] = (rule.annotations['runbook'] ?? '').split('#');
      expect(file, name).toMatch(/^docs\/ops\/runbooks\/[a-z0-9-]+\.md$/u);
      expect(existsSync(path(file)), `${name}: ${file}`).toBe(true);
      if (anchor !== undefined) expect(readFileSync(path(file), 'utf8'), `${name}: heading`).toMatch(new RegExp(`^#+ .*\\b${anchor}\\b`, 'mu'));
    }
  });
});

describe('the alerts of the spec', () => {
  it.each(SPEC_ALERTS)('$alert has a rule: $spec', ({ alert, for: wait, severity, expr }) => {
    const rule = byName.get(alert);
    expect(rule, `no rule named ${alert}`).toBeDefined();
    expect(rule?.for).toBe(wait);
    expect(rule?.labels['severity']).toBe(severity);
    for (const part of expr) expect(rule?.expr ?? '', alert).toContain(part);
  });

  it('has no rule the spec did not ask for', () => {
    expect([...byName.keys()].toSorted()).toEqual(SPEC_ALERTS.map((a) => a.alert).toSorted());
  });
});

describe('the metrics the rules read', () => {
  it('exist in the program\'s registry, or come from an exporter the rule names', async () => {
    const known = await registryNames();
    for (const { rule } of rules) {
      const name = rule.alert;
      const exporter = rule.annotations['exporter'];
      const external = exporter === undefined ? [] : (EXPORTERS[exporter] ?? []);
      if (exporter !== undefined) expect(Object.keys(EXPORTERS), `${name}: unknown exporter`).toContain(exporter);
      for (const metric of metricsOf(rule.expr)) {
        expect(known.has(metric) || external.includes(metric), `${name} reads "${metric}", which neither the registry nor its exporter has`).toBe(true);
      }
    }
  });

  it('reads the names out of an expression the way a person would', () => {
    expect(metricsOf('histogram_quantile(0.95, sum by (le) (rate(a_bucket{x="y"}[5m]))) > 0.2')).toEqual(['a_bucket']);
    expect(metricsOf('time() - max by (job) (b) > 3 * max by (job) (c)')).toEqual(['b', 'c']);
  });
});
