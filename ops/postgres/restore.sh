#!/bin/sh
# Restores the database to a point in time, from /backup, into a NEW data directory, then starts
# Postgres on it. It never touches the live data directory: restore into a fresh volume, check, then
# switch the application over (runbook).
#
#   TARGET_TIME  required: the instant to come back to, UTC, "YYYY-MM-DD HH:MM:SS" (the last commit at or
#                before it is the last one kept)
#   BASE         optional: which base backup (a name under base/); default the newest one made before TARGET_TIME
#   BACKUP_DIR   default /backup (mounted read-only is fine)
#   DATA_DIR     default /var/lib/postgresql/restore; must be empty
#   NO_START     set to 1 to prepare the directory and stop (the container's own entry point then starts it)
#
# Runs as root inside a postgres:17 container (it needs to hand the files to the postgres user).
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
BACKUP_DIR="${BACKUP_DIR:-/backup}"
DATA_DIR="${DATA_DIR:-/var/lib/postgresql/restore}"
: "${TARGET_TIME:?TARGET_TIME is required, UTC, YYYY-MM-DD HH:MM:SS}"
case "$TARGET_TIME" in
  [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]\ [0-9][0-9]:[0-9][0-9]:[0-9][0-9]) ;;
  *) echo "restore: TARGET_TIME must look like 2031-06-01 12:30:00 (UTC)" >&2; exit 2 ;;
esac
if [ -n "$(ls -A "$DATA_DIR" 2>/dev/null)" ]; then
  echo "restore: $DATA_DIR is not empty" >&2
  exit 2
fi

target_digits="$(printf '%s' "$TARGET_TIME" | tr -d ' :-')"
base="${BASE:-}"
if [ -z "$base" ]; then
  for dir in $(ls -1 "$BACKUP_DIR/base" | grep -E '^[0-9]{14}$' | sort -r); do
    if [ "$dir" -le "$target_digits" ]; then base="$dir"; break; fi
  done
fi
if [ -z "$base" ] || [ ! -f "$BACKUP_DIR/base/$base/backup_label" ]; then
  echo "restore: no base backup made before $TARGET_TIME" >&2
  exit 3
fi
echo "restore: base $base, target $TARGET_TIME UTC"

mkdir -p "$DATA_DIR"
cp -a "$BACKUP_DIR/base/$base/." "$DATA_DIR/"
rm -f "$DATA_DIR/postmaster.pid"
{
  echo "restore_command = 'sh $here/fetch-wal.sh $BACKUP_DIR/wal %f %p'"
  echo "recovery_target_time = '$TARGET_TIME+00'"
  echo "recovery_target_action = 'promote'"
  echo "recovery_target_inclusive = true"
} >> "$DATA_DIR/postgresql.auto.conf"
touch "$DATA_DIR/recovery.signal"
chown -R postgres:postgres "$DATA_DIR"
chmod 700 "$DATA_DIR"

if [ "${NO_START:-0}" = "1" ]; then exit 0; fi
# Archiving stays off until the restored database is checked: it must not write into the archive it came from.
exec gosu postgres postgres -D "$DATA_DIR" -c listen_addresses='*' -c archive_mode=off
