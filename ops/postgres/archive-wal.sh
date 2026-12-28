#!/bin/sh
# Postgres archive_command (spec 18: "database with WAL archiving"): `sh archive-wal.sh %p %f`.
# Copies one finished WAL segment into the archive, gzip-compressed as <name>.gz: a segment closed early by
# archive_timeout is zero-padded to its full 16 MB, and compressed it is a few kilobytes.
# Never overwrites: a segment already there must be identical (a retry after a crash), otherwise it fails
# loudly so Postgres keeps the segment and retries. The copy is written under a temporary name, flushed to
# disk, and renamed, so the restore never reads half a segment. Only that file and its directory are
# flushed: a whole-disk `sync` on a shared, busy disk is slow enough that the archive falls behind and
# the unarchived segments pile up in pg_wal.
set -eu
src="$1"
name="$2"
dir="${ARCHIVE_DIR:-/backup/wal}"
out="$dir/$name.gz"
if [ -f "$out" ]; then
  gzip -dc "$out" | cmp -s - "$src" && exit 0
  echo "archive-wal: $name is already archived and differs" >&2
  exit 1
fi
# Archived before compression existed.
if [ -f "$dir/$name" ]; then
  cmp -s "$src" "$dir/$name" && exit 0
  echo "archive-wal: $name is already archived and differs" >&2
  exit 1
fi
gzip -c "$src" > "$out.tmp"
sync "$out.tmp"
mv "$out.tmp" "$out"
sync "$dir"
