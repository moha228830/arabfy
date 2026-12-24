// Connection settings. Host, port and database come from the standard PG*
// environment variables unless given; the user is always the role, and the
// password from ARABFY_<ROLE>_PASSWORD (or PGPASSWORD, which pg reads itself).
//
// Every role connection also carries its time limits and its name (spec 18.1, SCL-12). They are
// startup parameters of the connection, so they hold without any change to the roles in the
// cluster, and the same connection string works behind a pooler that passes them on.
import { hostname } from 'node:os';
import type { ClientConfig } from 'pg';
import { DB_ROLES, passwordEnvName, type DbRole } from './roles.ts';

export interface DatabaseConfig {
  readonly host?: string;
  readonly port?: number;
  readonly database?: string;
  /** Largest number of connections per role pool. Default 10. */
  readonly poolMax?: number;
  /** Which copy of the program this is; part of every connection's application name. Default the host name. */
  readonly instance?: string;
}

/** The limits a role's connections run under, in milliseconds. A role absent from a field has no limit of that kind. */
interface RoleLimits {
  readonly statementMs?: number;
  readonly lockMs?: number;
  readonly idleInTransactionMs?: number;
}

export const ROLE_LIMITS: Readonly<Record<DbRole, RoleLimits>> = {
  arabfy_app: { statementMs: 5000, lockMs: 2000, idleInTransactionMs: 10_000 },
  arabfy_platform: { idleInTransactionMs: 10_000 },
  arabfy_render: { statementMs: 2000, idleInTransactionMs: 10_000 },
  arabfy_migrator: { lockMs: 3000 },
};

function isRole(user: string): user is DbRole {
  return (DB_ROLES as readonly string[]).includes(user);
}

/** `arabfy_app` -> `arabfy-app-<instance>`: what pg_stat_activity shows for the connection. */
function applicationName(role: DbRole, instance: string | undefined): string {
  return `${role.replace('_', '-')}-${instance ?? hostname()}`;
}

function limitsOf(role: DbRole): ClientConfig {
  const limits = ROLE_LIMITS[role];
  return {
    ...(limits.statementMs === undefined ? {} : { statement_timeout: limits.statementMs }),
    ...(limits.lockMs === undefined ? {} : { lock_timeout: limits.lockMs }),
    ...(limits.idleInTransactionMs === undefined ? {} : { idle_in_transaction_session_timeout: limits.idleInTransactionMs }),
  };
}

/** Settings for logging in as `user` (a role, or the superuser in tests and tooling). */
export function connectionConfig(user: string, config: DatabaseConfig = {}): ClientConfig {
  const password = isRole(user) ? process.env[passwordEnvName(user)] : undefined;
  return {
    user,
    ...(config.host === undefined ? {} : { host: config.host }),
    ...(config.port === undefined ? {} : { port: config.port }),
    ...(config.database === undefined ? {} : { database: config.database }),
    ...(password === undefined ? {} : { password }),
    ...(isRole(user) ? { application_name: applicationName(user, config.instance), ...limitsOf(user) } : {}),
  };
}
