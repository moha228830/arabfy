#!/bin/sh
# Sets the passwords of the four application roles from the environment, once after db/bootstrap.sql made them
# (bootstrap deliberately sets none). Run inside the database container as the superuser:
#   docker compose -f docker-compose.prod.yml exec -T db sh /ops/postgres/set-role-passwords.sh
# Reads ARABFY_APP_PASSWORD, ARABFY_PLATFORM_PASSWORD, ARABFY_RENDER_PASSWORD and ARABFY_MIGRATOR_PASSWORD; refuses
# a missing or short one. The passwords never appear in the command line or the server log.
set -eu
for role in app platform render migrator; do
  upper="$(printf '%s' "$role" | tr 'a-z' 'A-Z')"
  eval "value=\${ARABFY_${upper}_PASSWORD:-}"
  if [ "${#value}" -lt 24 ]; then echo "set-role-passwords: ARABFY_${upper}_PASSWORD is missing or shorter than 24 characters" >&2; exit 1; fi
  psql -X -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-arabfy}" -v ON_ERROR_STOP=1 -v "pw=$value" <<SQL
SELECT format('ALTER ROLE %I PASSWORD %L', 'arabfy_$role', :'pw') \gexec
SQL
done
echo "role passwords set"
