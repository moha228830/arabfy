// Connection settings. Host, port and database come from the standard PG*
// environment variables unless given; the user is always the role, and the
// password from ARABFY_<ROLE>_PASSWORD (or PGPASSWORD, which pg reads itself).
//
// Behind a pooler (PgBouncer in transaction mode, spec 18.1) the program's pools connect to PGHOST, and what cannot
// share a server connection connects to PGHOST_DIRECT / PGPORT_DIRECT instead: the migrator (a session lock), the
// render sessions (kept named statements) and anything that listens. Without them there is no pooler and both are
// the same database. A role's time limits are settings of the role (db/bootstrap.sql), not startup parameters,
// because a pooler refuses startup parameters.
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
  /** Where to connect past a pooler. Default PGHOST_DIRECT, then `host`. */
  readonly directHost?: string;
  /** Default PGPORT_DIRECT, then `port`. */
  readonly directPort?: number;
}

function isRole(user: string): user is DbRole {
  return (DB_ROLES as readonly string[]).includes(user);
}

/** `arabfy_app` -> `arabfy-app-<instance>`: what pg_stat_activity shows for the connection. */
function applicationName(role: DbRole, instance: string | undefined): string {
  return `${role.replace('_', '-')}-${instance ?? hostname()}`;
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
    ...(isRole(user) ? { application_name: applicationName(user, config.instance) } : {}),
  };
}

/** Like connectionConfig, for a connection that must not go through the pooler. */
export function directConnectionConfig(user: string, config: DatabaseConfig = {}): ClientConfig {
  const host = config.directHost ?? process.env['PGHOST_DIRECT'];
  const envPort = process.env['PGPORT_DIRECT'];
  const port = config.directPort ?? (envPort === undefined ? undefined : Number(envPort));
  return {
    ...connectionConfig(user, config),
    ...(host === undefined ? {} : { host }),
    ...(port === undefined ? {} : { port }),
  };
}
