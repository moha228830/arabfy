#!/bin/sh
# The health of the backups, for the monitor (spec 18: an alert on a failed backup). Exit 0 only when the
# newest base backup is younger than BACKUP_MAX_AGE_HOURS (default 26) and the WAL archive has not failed.
# Run as the postgres user inside the database container.
set -eu
BACKUP_DIR="${BACKUP_DIR:-/backup}"
max_hours="${BACKUP_MAX_AGE_HOURS:-26}"
newest="$(ls -1 "$BACKUP_DIR/base" 2>/dev/null | grep -E '^[0-9]{14}$' | sort | tail -n 1 || true)"
if [ -z "$newest" ]; then echo "backup: none" >&2; exit 1; fi
now="$(date -u +%Y%m%d%H%M%S)"
age_hours="$(psql -XAtc "SELECT floor(extract(epoch FROM (to_timestamp('$now','YYYYMMDDHH24MISS') - to_timestamp('$newest','YYYYMMDDHH24MISS'))) / 3600)")"
failing="$(psql -XAtc "SELECT (last_failed_time IS NOT NULL AND (last_archived_time IS NULL OR last_failed_time > last_archived_time)) FROM pg_stat_archiver")"
echo "backup: newest $newest, ${age_hours}h old, archiver failing: $failing"
[ "$failing" = "f" ] && [ "$age_hours" -le "$max_hours" ]
