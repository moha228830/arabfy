# The extraction image

Where a merchant's PDF, Word or Excel file is read (spec 12.5, BLD-20). Separate
from the build workshop image: Python 3.12 slim, one pinned library
(`pypdfium2`), and five small Python files. No Node, no git, no engine, no tool
client, no keys.

```
docker build -t arabfy-extract:dev docker/extract
```

Measured on the development machine: about 43 seconds with the base image in the
cache (one `pip install` of a 3 MB wheel, one `useradd`); 213 MB on disk as
shown by `docker images`, 53 MB as content.

## How it is run

`src/modules/studio/infra/extract` starts one container per file, from this
image, with **no network at all** (Docker network mode `none`: loopback only), a
read-only root, no capabilities, 1 GiB of memory with no swap, 64 processes and a
128 MB tmpfs. It copies the file in, runs

```
python3 -I /opt/arabfy-extract/extract.py <pdf|docx|xlsx> /work/input.bin /work/result.json '<limits json>'
```

under the wall-time limit, reads `result.json` with a byte limit, and removes the
container. The platform decides the kind from the file's bytes and checks the zip
directory before any of this; the program checks again while it inflates.

## What is in it

| Path | What |
| --- | --- |
| `extract.py` | The entry point: reads the limits, runs the right reader, writes the result, never evaluates the text. |
| `pdf_text.py` | PDF text with pypdfium2: characters, pieces, runs and words, as in nobel. |
| `arabic_order.py` | Visual glyph order to logical Arabic order, Latin and digit runs kept as written. |
| `office_text.py` | Word and Excel as text: headings, paragraphs, tables; each sheet as a table. Standard library only. |
| `refusal.py` | The refusal reasons the program reports. |
| `lib/` | pypdfium2, installed from `requirements.txt` with `--require-hashes --no-deps --only-binary`. |

`pdf_text.py`, `arabic_order.py` and `office_text.py` are ported from nobel
(`src/platform/pdf-extract.py` and `office-extract.py` at main 540d4b99); each
file's header says what was kept and what changed.

## The pin

`requirements.txt` names pypdfium2 by version and by the sha256 of its Linux
x86-64 wheel (the pin nobel's sandbox image uses). pip refuses any other file.
On another CPU architecture the wheel, and so the hash, differs: add that
architecture's hash to the same line.
