"""Arabfy's extraction workshop program (spec 12.5, BLD-20).

    python3 -I extract.py <kind> <input> <result.json> <limits-json>

kind is pdf, docx or xlsx, decided by the platform from the file's bytes. Always writes <result.json> and exits 0 for a
file it read or refused: {"ok":true,"text":...,"pages":N,"truncated":bool} or {"ok":false,"reason":...}. Runs in a
container with no network, a read-only root and a memory wall; the platform kills it past its wall time. The text it
returns is data about a stranger's file, nothing more: no part of it is ever evaluated here.
"""

import json
import os
import re
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, 'lib')]

from refusal import Refused  # noqa: E402  (after the path is set: -I drops the script's own folder)

# Control characters other than tab and newline have no place in text a model will read.
CONTROLS = re.compile('[\x00-\x08\x0b-\x1f\x7f-\x9f  ]')


def clean(text, limit):
    text = CONTROLS.sub('', text.replace('\r\n', '\n').replace('\r', '\n'))
    return (text[:limit], True) if len(text) > limit else (text, False)


def run(kind, source, limits, deadline):
    if kind == 'pdf':
        import pdf_text
        text, pages, cut = pdf_text.extract(source, limits, deadline)
    elif kind in ('docx', 'xlsx'):
        import office_text
        text, pages, cut = office_text.extract(kind, source, limits, deadline)
    else:
        raise Refused('failed')
    text, over = clean(text, limits['maxOutputChars'])
    return {'ok': True, 'text': text, 'pages': pages, 'truncated': bool(cut or over)}


def main(argv):
    kind, source, target, raw = argv[1:5]
    limits = json.loads(raw)
    deadline = time.monotonic() + limits['deadlineMs'] / 1000
    try:
        result = run(kind, source, limits, deadline)
    except Refused as refusal:
        result = {'ok': False, 'reason': refusal.reason}
    except MemoryError:
        result = {'ok': False, 'reason': 'failed'}
    except Exception:
        traceback.print_exc(file=sys.stderr)
        result = {'ok': False, 'reason': 'failed'}
    with open(target, 'w', encoding='utf-8') as out:
        json.dump(result, out, ensure_ascii=False)


if __name__ == '__main__':
    main(sys.argv)
