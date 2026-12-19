// The four database roles (spec section 7.1). Only the names live here; what
// each may do is decided by db/bootstrap.sql and the migrations.

export const DB_ROLES = ['arabfy_migrator', 'arabfy_app', 'arabfy_platform', 'arabfy_render'] as const;

export type DbRole = (typeof DB_ROLES)[number];

/** `arabfy_app` -> `ARABFY_APP_PASSWORD`. */
export function passwordEnvName(role: DbRole): string {
  return `${role.toUpperCase()}_PASSWORD`;
}
