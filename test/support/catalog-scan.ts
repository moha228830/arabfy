// Reads the catalog of a test database and reports tenancy violations as
// strings (empty means clean). Used by coverage.test.ts on a good database and
// on a deliberately broken one, so the scan is proven able to fail.
import type pg from 'pg';

async function rows(pool: pg.Pool, text: string): Promise<string[]> {
  const result = await pool.query<{ problem: string }>(text);
  return result.rows.map((r) => r.problem);
}

/** TEN-3: every table with a store_id column is isolated, and no role cheats. */
export async function isolationProblems(pool: pg.Pool): Promise<string[]> {
  const tables = await rows(
    pool,
    `SELECT format('%s: %s', c.relname, p.reason) AS problem
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
     JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'store_id' AND NOT a.attisdropped
     CROSS JOIN LATERAL (VALUES
       ('row level security is not enabled', NOT c.relrowsecurity),
       ('row level security is not forced', NOT c.relforcerowsecurity),
       ('no policy', NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = c.oid)),
       ('store_id is nullable', NOT a.attnotnull),
       ('store_id is not uuid', a.atttypid <> 'uuid'::regtype)
     ) AS p(reason, failed)
     WHERE c.relkind IN ('r', 'p') AND p.failed
     ORDER BY 1`,
  );
  const owners = await rows(
    pool,
    `SELECT format('arabfy_app owns table %s', c.relname) AS problem
     FROM pg_class c
     WHERE c.relkind IN ('r', 'p', 'v', 'm') AND c.relowner = 'arabfy_app'::regrole`,
  );
  const roles = await rows(
    pool,
    `SELECT format('role %s has %s', rolname, attr) AS problem
     FROM pg_roles
     CROSS JOIN LATERAL (VALUES
       ('BYPASSRLS', rolbypassrls), ('SUPERUSER', rolsuper), ('CREATEDB', rolcreatedb),
       ('CREATEROLE', rolcreaterole)
     ) AS x(attr, present)
     WHERE rolname IN ('arabfy_app', 'arabfy_platform', 'arabfy_render', 'arabfy_migrator') AND present
     ORDER BY 1`,
  );
  return [...tables, ...owners, ...roles];
}

/** TEN-7: a foreign key between two store_id tables is composite and carries store_id. */
export async function foreignKeyProblems(pool: pg.Pool): Promise<string[]> {
  return rows(
    pool,
    `SELECT format('%s.%s -> %s is not a composite key including store_id',
                   child.relname, con.conname, parent.relname) AS problem
     FROM pg_constraint con
     JOIN pg_class child ON child.oid = con.conrelid
     JOIN pg_class parent ON parent.oid = con.confrelid
     JOIN pg_namespace n ON n.oid = child.relnamespace AND n.nspname = 'public'
     JOIN pg_attribute child_sid ON child_sid.attrelid = child.oid
       AND child_sid.attname = 'store_id' AND NOT child_sid.attisdropped
     JOIN pg_attribute parent_sid ON parent_sid.attrelid = parent.oid
       AND parent_sid.attname = 'store_id' AND NOT parent_sid.attisdropped
     WHERE con.contype = 'f'
       AND NOT EXISTS (
         SELECT 1
         FROM unnest(con.conkey, con.confkey) AS k(child_col, parent_col)
         WHERE k.child_col = child_sid.attnum AND k.parent_col = parent_sid.attnum
       )
     ORDER BY 1`,
  );
}
