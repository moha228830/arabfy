#!/bin/sh
# Postgres restore_command (written by restore.sh): `sh fetch-wal.sh <archive dir> %f %p`.
# Reads one archived WAL segment back: <name>.gz as archive-wal.sh writes it, or the plain <name> an older
# archive holds. Exits non-zero when the archive has no such file, which tells Postgres the archive ends here.
set -eu
dir="$1"
name="$2"
dest="$3"
if [ -f "$dir/$name.gz" ]; then
  gzip -dc "$dir/$name.gz" > "$dest"
elif [ -f "$dir/$name" ]; then
  cp "$dir/$name" "$dest"
else
  exit 1
fi
