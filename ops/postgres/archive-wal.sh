#!/bin/sh
# Postgres archive_command (spec 18: "database with WAL archiving"): `sh archive-wal.sh %p %f`.
# Copies one finished WAL segment into the archive. Never overwrites: a segment already there must be
# identical (a retry after a crash), otherwise it fails loudly so Postgres keeps the segment and retries.
# The copy is written under a temporary name and renamed, so the restore never reads half a segment.
set -eu
src="$1"
name="$2"
dir="${ARCHIVE_DIR:-/backup/wal}"
if [ -f "$dir/$name" ]; then
  cmp -s "$src" "$dir/$name" && exit 0
  echo "archive-wal: $name is already archived and differs" >&2
  exit 1
fi
cp "$src" "$dir/$name.tmp"
sync
mv "$dir/$name.tmp" "$dir/$name"
