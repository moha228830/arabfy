"""Arabic reading order for text drawn by a PDF (spec 12.5).

Ported from nobel, src/platform/pdf-extract.py at main 540d4b99 (the text-ordering functions, unchanged in logic).
A PDF stores Arabic as visual glyph clusters left to right; the model must read it in logical order, with Latin runs,
digits, prices and codes kept as written. Pure functions: no file, no PDF library, no clock.
"""

def is_arabic(ch):
    o = ord(ch)
    return 0x0600 <= o <= 0x06FF or 0x0750 <= o <= 0x077F or 0x08A0 <= o <= 0x08FF or 0xFB50 <= o <= 0xFDFF or 0xFE70 <= o <= 0xFEFF


def kind_of(ch):
    if is_arabic(ch):
        return 'A'
    if ch.isalnum():
        return 'L'
    return 'N'


def segments_of(word):
    """A visual word (glyph clusters, left to right) split into Arabic and Latin/digit segments. A neutral between two
    clusters of one kind belongs to that kind («0.500», «C2-P01», «11:59»); one at an edge belongs to its neighbour.
    Each segment is (kind, clusters, neutrals at its right edge)."""
    kinds = []
    for cl in word:
        letters = [kind_of(c) for c in cl]
        kinds.append('A' if 'A' in letters else 'L' if 'L' in letters else 'N')
    if all(k == 'N' for k in kinds):
        return [('N', list(word), 0)]
    resolved = []
    for i, k in enumerate(kinds):
        if k != 'N':
            resolved.append(k)
            continue
        left = next((kinds[j] for j in range(i - 1, -1, -1) if kinds[j] != 'N'), None)
        right = next((kinds[j] for j in range(i + 1, len(kinds)) if kinds[j] != 'N'), None)
        if left is None or right is None:
            resolved.append(left or right)
        else:
            resolved.append(left if left == right else 'A')
    out = []
    for cl, k, own in zip(word, resolved, kinds):
        if out and out[-1][0] == k:
            out[-1][1].append(cl)
        else:
            out.append([k, [cl], 0])
        out[-1][2] = out[-1][2] + 1 if own == 'N' else 0
    return [(k, clusters, trailing if k == 'L' else 0) for k, clusters, trailing in out]


def text_of(clusters):
    return ''.join(''.join(cl) for cl in clusters)


PAIRS = (('(', ')'), ('[', ']'), ('{', '}'), ('«', '»'))


def balanced(text):
    """A PDF drawn right to left may store either glyph of a mirrored pair; after reordering, each pair alternates."""
    for opener, closer in PAIRS:
        spots = [i for i, ch in enumerate(text) if ch in (opener, closer)]
        if len(spots) < 2 or len(spots) % 2:
            continue
        chars = list(text)
        for n, i in enumerate(spots):
            chars[i] = opener if n % 2 == 0 else closer
        text = ''.join(chars)
    return text


def logical_line(words):
    """Visual words (left to right, each a list of glyph clusters) to the line as it is read.

    A line whose letters are mostly Arabic is read right to left: its Arabic segments are reversed cluster by cluster (a
    lam-alef ligature is one cluster and keeps its own order), while a run of Latin and digits (a code, a price, a
    colour, «HAMA Specialty Coffee») keeps its own left-to-right order, and a neutral the page drew at that run's right
    edge («FFFFFF#») is read before it. Any other line is kept as drawn.
    """
    letters = [kind_of(c) for w in words for cl in w for c in cl]
    arabic = letters.count('A')
    latin = sum(1 for w in words for cl in w for c in cl if c.isascii() and c.isalpha())
    if arabic == 0 or (latin > arabic * 3 and arabic < 4):
        return tidy(balanced(' '.join(text_of(w) for w in words)))
    items = []
    for n, w in enumerate(words):
        if n:
            items.append(('S', [], 0))
        items.extend(segments_of(w))
    out, block = [], []

    def flush():
        # The block is in visual order: a space at its left edge is read after it, one at its right edge before it.
        after = False
        while block and block[0][0] == 'S':
            block.pop(0)
            after = True
        while block and block[-1][0] == 'S':
            block.pop()
        if not block:
            return
        text = ''.join(' ' if kind == 'S' else text_of(clusters) for kind, clusters, _ in block)
        moved = block[-1][2]
        if 0 < moved < len(text):
            text = text[len(text) - moved:] + text[:len(text) - moved]
        out.append(text)
        if after:
            out.append(' ')
        block.clear()

    for item in reversed(items):
        kind = item[0]
        if kind == 'L' or (kind == 'S' and block):
            block.insert(0, item)
            continue
        flush()
        if kind == 'S':
            out.append(' ')
        elif kind == 'A':
            out.append(text_of(list(reversed(item[1]))))
        else:
            out.append(text_of(item[1]))
    flush()
    text = ''.join(out)
    while '  ' in text:
        text = text.replace('  ', ' ')
    return tidy(balanced(text.strip()))


def tidy(text):
    """No space inside a bracket or quote, none before a comma or colon: a run drawn apart is not a word apart."""
    for opener in '«([{':
        text = text.replace(opener + ' ', opener)
    for closer in '»)]}،,:؛':
        text = text.replace(' ' + closer, closer)
    return text


PNG_COLOUR_TYPE = {1: 0, 3: 2, 4: 6}  # channels → PNG colour type: grey, RGB, RGBA

