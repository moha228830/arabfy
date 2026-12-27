// TEN-3 and TEN-7: scan the catalog. Every table with a store_id has RLS
// enabled and forced plus a policy; arabfy_app owns no table and bypasses
// nothing; every foreign key between two store_id tables is composite and
// includes store_id. A second, deliberately broken database proves the scan
// can fail.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { foreignKeyProblems, isolationProblems } from '../support/catalog-scan.ts';
import { createShopTables, createTenantTable } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let good: TestDatabase;
let broken: TestDatabase;

beforeAll(async () => {
  good = await createTestDatabase();
  await createShopTables(good);
  await createTenantTable(good, { name: 'notes', columns: ['body text'] });

  broken = await createTestDatabase();
  await createTenantTable(broken, { name: 'products' });
  await broken.admin.query(`
    CREATE TABLE no_rls (store_id uuid NOT NULL, id uuid PRIMARY KEY);
    CREATE TABLE unforced (store_id uuid NOT NULL, id uuid PRIMARY KEY);
    ALTER TABLE unforced ENABLE ROW LEVEL SECURITY;
    CREATE TABLE no_policy (store_id uuid NOT NULL, id uuid PRIMARY KEY);
    ALTER TABLE no_policy ENABLE ROW LEVEL SECURITY;
    ALTER TABLE no_policy FORCE ROW LEVEL SECURITY;
    CREATE TABLE nullable_store (store_id uuid, id uuid PRIMARY KEY);
    ALTER TABLE nullable_store ENABLE ROW LEVEL SECURITY;
    ALTER TABLE nullable_store FORCE ROW LEVEL SECURITY;
    CREATE POLICY p ON nullable_store USING (true);
    CREATE TABLE app_owned (id uuid);
    ALTER TABLE app_owned OWNER TO arabfy_app;
    CREATE TABLE weak_parent (store_id uuid NOT NULL, id uuid NOT NULL UNIQUE, PRIMARY KEY (store_id, id));
    CREATE TABLE weak_child (store_id uuid NOT NULL, id uuid PRIMARY KEY,
      parent_id uuid REFERENCES weak_parent (id));
  `);
});

afterAll(async () => {
  await Promise.all([good.drop(), broken.drop()]);
});

describe('TEN-3: isolation coverage', () => {
  it('a database built to the rules has no problems', async () => {
    expect(await isolationProblems(good.admin)).toEqual([]);
  });

  it('the shipped migrations alone have no problems', async () => {
    const fresh = await createTestDatabase();
    try {
      expect(await isolationProblems(fresh.admin)).toEqual([]);
      // A table without store_id escapes row level security entirely, so every
      // such table must be named here on purpose. New tenant tables need no edit.
      // plans and account_plans (0025): the three plans and the plan each account is on. An account has a plan before it has a store,
      // and every store reads the same plans; the app role reads them through plan_of_store, and only the platform admin's use case writes account_plans.
      // fair_use_hits (0029): the shared counter of the fair-use caps (spec 16), unlogged, keys are an address or a store id; only the app role writes it.
      // job_leases (0043): the lease each periodic job takes before it runs (spec 18.1), one row per job name and no store; only the app role writes it.
      // funnel_events (0027): product metrics of spec 18, ids only, written by every store's events and read only by the platform admin,
      // so it belongs to no store; the app role may only insert (and read the id column).
      // traffic_salts and traffic_rollup_state (0170): the salt of each day, the same for every store, and how far the
      // roll-up has read; neither says anything of a store.
      // admin_mfa, admin_recovery_codes and admin_sessions (0026): the platform team's own sign-in, per account and never per
      // store; the app role alone writes them and the platform role has no grant at all, so no store's role can read one.
      // shipment_transitions (0103): the moves a parcel may make, a fixed table the same for every store, like order_transitions.
      // plan_app_kinds (0090): which kinds of app a plan may install; plan data, the same for every store, like plans.
      // service_requests, service_uploads and starter_operations (0021): made by a visitor or an account
      // before any store is in question, read back only by the account that made them and platform admins.
      const platformTables = await fresh.admin.query<{ relname: string }>(
        `SELECT c.relname FROM pg_class c
          WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
            AND NOT EXISTS (SELECT 1 FROM pg_attribute a
                             WHERE a.attrelid = c.oid AND a.attname = 'store_id' AND NOT a.attisdropped)
          ORDER BY 1`,
      );
      expect(platformTables.rows.map((r) => r.relname)).toEqual([
        'account_audit_log',
        // The account's second step (spec 18.13): no store, its own grants to the application role only.
        'account_mfa',
        'account_mfa_recovery_codes',
        'account_plans',
        'accounts',
        'admin_mfa',
        'admin_recovery_codes',
        'admin_sessions',
        'auth_attempts',
        'email_confirmations',
        'fair_use_hits',
        'funnel_events',
        'identity_settings',
        'job_leases',
        'order_transitions',
        'plan_app_kinds',
        'plans',
        'platform_alerts',
        'recovery_codes',
        'schema_migrations',
        'service_requests',
        'service_uploads',
        'sessions',
        'shipment_transitions',
        'signup_allowlist',
        'starter_operations',
        'stores',
        'stream_tickets',
        'traffic_rollup_state',
        'traffic_salts',
        'usage_limits',
      ]);
    } finally {
      await fresh.drop();
    }
  });

  it('every kind of violation is found when present', async () => {
    const found = await isolationProblems(broken.admin);
    expect(found).toContain('no_rls: row level security is not enabled');
    expect(found).toContain('no_rls: row level security is not forced');
    expect(found).toContain('no_rls: no policy');
    expect(found).toContain('unforced: row level security is not forced');
    expect(found).toContain('no_policy: no policy');
    expect(found).toContain('nullable_store: store_id is nullable');
    expect(found).toContain('arabfy_app owns table app_owned');
  });

  it('a role with BYPASSRLS is found', async () => {
    await broken.admin.query('ALTER ROLE arabfy_render BYPASSRLS');
    try {
      expect(await isolationProblems(broken.admin)).toContain('role arabfy_render has BYPASSRLS');
    } finally {
      await broken.admin.query('ALTER ROLE arabfy_render NOBYPASSRLS');
    }
  });

  it('the four roles can log in and inherit nothing', async () => {
    const r = await good.admin.query<{ rolname: string; rolcanlogin: boolean; rolinherit: boolean }>(
      `SELECT rolname, rolcanlogin, rolinherit FROM pg_roles WHERE rolname LIKE 'arabfy\\_%' ORDER BY 1`,
    );
    expect(r.rows).toEqual([
      { rolname: 'arabfy_app', rolcanlogin: true, rolinherit: false },
      { rolname: 'arabfy_migrator', rolcanlogin: true, rolinherit: false },
      { rolname: 'arabfy_platform', rolcanlogin: true, rolinherit: false },
      { rolname: 'arabfy_render', rolcanlogin: true, rolinherit: false },
    ]);
  });

  it('only the migrator can create anything in the schema', async () => {
    const r = await good.admin.query<{ role: string; can: boolean }>(
      `SELECT r AS role, has_schema_privilege(r, 'public', 'CREATE') AS can
       FROM unnest(ARRAY['arabfy_app', 'arabfy_platform', 'arabfy_render', 'arabfy_migrator']) AS r ORDER BY 1`,
    );
    expect(r.rows).toEqual([
      { role: 'arabfy_app', can: false },
      { role: 'arabfy_migrator', can: true },
      { role: 'arabfy_platform', can: false },
      { role: 'arabfy_render', can: false },
    ]);
  });

  it('the render role has no privilege on any table by default', async () => {
    const r = await good.admin.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
       AND has_table_privilege('arabfy_render', oid, 'SELECT')`,
    );
    expect(r.rows).toEqual([]);
  });
});

describe('TEN-7: foreign keys between tenant tables', () => {
  it('composite keys including store_id pass', async () => {
    expect(await foreignKeyProblems(good.admin)).toEqual([]);
  });

  it('a single-column key between two store_id tables is found', async () => {
    expect(await foreignKeyProblems(broken.admin)).toEqual([
      'weak_child.weak_child_parent_id_fkey -> weak_parent is not a composite key including store_id',
    ]);
  });
});
