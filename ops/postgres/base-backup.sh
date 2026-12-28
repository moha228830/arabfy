#!/bin/sh
# One base backup, verified, then the retention. Run as the postgres user inside the database container,
# once a day (runbook): docker compose exec -T -u postgres db sh /ops/postgres/base-backup.sh
#
#   BACKUP_DIR   where backups live (default /backup): base/<UTC time> and wal/
#   BACKUP_KEEP  how many base backups to keep (default 7); the WAL older than the oldest kept is removed
#
# The backup is made under <time>.partial and renamed only after pg_verifybackup passed, so a directory
# without ".partial" is a good backup. A failure leaves the old backups alone and exits non-zero.
set -eu
BACKUP_DIR="${BACKUP_DIR:-/backup}"
KEEP="${BACKUP_KEEP:-7}"
stamp="$(date -u +%Y%m%d%H%M%S)"
tmp="$BACKUP_DIR/base/$stamp.partial"
final="$BACKUP_DIR/base/$stamp"

pg_basebackup -D "$tmp" -X stream -c fast -F p -l "arabfy-$stamp"
pg_verifybackup "$tmp" >/dev/null
mv "$tmp" "$final"
echo "base backup: $final"

# Retention. Names are fixed-width UTC times, so the order of names is the order of time.
count=0
for dir in $(ls -1 "$BACKUP_DIR/base" | grep -E '^[0-9]{14}$' | sort -r); do
  count=$((count + 1))
  if [ "$count" -gt "$KEEP" ]; then
    rm -rf "${BACKUP_DIR:?}/base/$dir"
  else
    oldest="$dir"
  fi
done
# Leftovers of backups that failed half-way.
rm -rf "$BACKUP_DIR"/base/*.partial 2>/dev/null || true
first_wal="$(sed -n 's/^START WAL LOCATION: .*(file \([0-9A-F]\{24\}\)).*/\1/p' "$BACKUP_DIR/base/$oldest/backup_label")"
if [ -n "$first_wal" ]; then
  # Compressed segments (archive-wal.sh), then any plain ones an older archive left.
  pg_archivecleanup -x .gz "$BACKUP_DIR/wal" "$first_wal"
  pg_archivecleanup "$BACKUP_DIR/wal" "$first_wal"
fi
date -u +%Y-%m-%dT%H:%M:%SZ > "$BACKUP_DIR/last-backup"
