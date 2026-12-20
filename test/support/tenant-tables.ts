// Throw-away tenant tables built exactly as spec sections 6 and 7 require, so
// the tenancy tests have something to bite on. They are not the real catalog or orders
// tables (shop_orders is named so as not to meet the orders module's table).
import { randomUUID } from 'node:crypto';
import type { TestDatabase } from './test-database.ts';

export interface ForeignKeySpec {
  /** Column in this table holding the id of the referenced row. */
  readonly column: string;
  /** Referenced tenant table; the key becomes (store_id, column) -> (store_id, id). */
  readonly references: string;
}

export interface TenantTableSpec {
  readonly name: string;
  /** Column definitions after store_id and id, e.g. `title text NOT NULL`. */
  readonly columns?: readonly string[];
  readonly foreignKeys?: readonly ForeignKeySpec[];
}

const identifier = /^[a-z_][a-z0-9_]*$/;

function ident(value: string): string {
  if (!identifier.test(value)) throw new Error(`bad identifier ${value}`);
  return value;
}

export const POLICY_PREDICATE = "store_id = NULLIF(current_setting('app.store_id', true), '')::uuid";

export function tenantTableSql(spec: TenantTableSpec): string {
  const name = ident(spec.name);
  const lines = [
    'store_id uuid NOT NULL REFERENCES stores (id)',
    'id uuid NOT NULL',
    ...(spec.columns ?? []),
    'PRIMARY KEY (store_id, id)',
    ...(spec.foreignKeys ?? []).map(
      (fk) =>
        `FOREIGN KEY (store_id, ${ident(fk.column)}) REFERENCES ${ident(fk.references)} (store_id, id)`,
    ),
  ];
  return [
    `CREATE TABLE ${name} (${lines.join(', ')});`,
    `ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE ${name} FORCE ROW LEVEL SECURITY;`,
    `CREATE POLICY tenant_isolation ON ${name} USING (${POLICY_PREDICATE}) WITH CHECK (${POLICY_PREDICATE});`,
    `CREATE POLICY platform_read ON ${name} FOR SELECT TO arabfy_platform USING (true);`,
  ].join('\n');
}

export async function createTenantTable(td: TestDatabase, spec: TenantTableSpec): Promise<void> {
  await td.asMigrator(tenantTableSql(spec));
}

/** The usual pair: products, and orders that point at a product. */
export async function createShopTables(td: TestDatabase): Promise<void> {
  await createTenantTable(td, { name: 'products', columns: ['title text NOT NULL'] });
  await createTenantTable(td, {
    name: 'shop_orders',
    columns: ['product_id uuid NOT NULL', 'note text'],
    foreignKeys: [{ column: 'product_id', references: 'products' }],
  });
}

export async function insertStore(td: TestDatabase, subdomain: string): Promise<string> {
  const id = randomUUID();
  await td.admin.query('INSERT INTO stores (id, subdomain) VALUES ($1, $2)', [id, subdomain]);
  return id;
}

export async function insertProduct(td: TestDatabase, storeId: string, title: string): Promise<string> {
  const id = randomUUID();
  await td.admin.query('INSERT INTO products (store_id, id, title) VALUES ($1, $2, $3)', [storeId, id, title]);
  return id;
}
