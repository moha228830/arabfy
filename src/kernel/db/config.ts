// Connection settings. Host, port and database come from the standard PG*
// environment variables unless given; the user is always the role, and the
// password from ARABFY_<ROLE>_PASSWORD (or PGPASSWORD, which pg reads itself).
import type { ClientConfig } from 'pg';
import { DB_ROLES, passwordEnvName, type DbRole } from './roles.ts';

export interface DatabaseConfig {
  readonly host?: string;
  readonly port?: number;
  readonly database?: string;
  /** Largest number of connections per role pool. Default 10. */
  readonly poolMax?: number;
}

function isRole(user: string): user is DbRole {
  return (DB_ROLES as readonly string[]).includes(user);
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
  };
}
