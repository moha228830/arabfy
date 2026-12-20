#!/bin/sh
# The database container's entry point in production (and in the restore drill): the official image's
# entry point, with WAL archiving switched on. The archive and the base backups live under /backup,
# which is a volume of its own, never the data volume.
set -eu
mkdir -p "${ARCHIVE_DIR:-/backup/wal}" "${BACKUP_DIR:-/backup}/base"
chown postgres:postgres "${BACKUP_DIR:-/backup}" "${ARCHIVE_DIR:-/backup/wal}" "${BACKUP_DIR:-/backup}/base"
exec docker-entrypoint.sh postgres \
  -c wal_level=replica \
  -c archive_mode=on \
  -c "archive_timeout=${ARCHIVE_TIMEOUT:-60}" \
  -c "archive_command=sh /ops/postgres/archive-wal.sh %p %f" \
  "$@"
