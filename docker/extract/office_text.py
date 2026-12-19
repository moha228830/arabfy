"""Word and Excel text for Arabfy's extraction workshop (spec 12.5).

Ported from nobel, src/platform/office-extract.py at main 540d4b99: the docx and xlsx readers (headings, paragraphs and
tables; each sheet as a table), standard library only. Not ported: PowerPoint and pictures. Changes from the original:
the zip directory is checked again here (the platform checked it before the file arrived), the bytes of every part are
counted as they inflate and not as the directory states them, and an XML part in an encoding other than UTF-8 is refused
(the DOCTYPE check below reads bytes, so a UTF-16 or EBCDIC part would walk past it).

A stranger's file, so: no DTD or entity in any XML part (the expansion attacks need one), a cap on each part's
uncompressed size and on the whole read, a cap on rows and columns, and a deadline checked between parts.
"""

import re
import time
import xml.etree.ElementTree as ET
import zipfile

from refusal import Refused

MAX_ROWS = 2_000
MAX_COLUMNS = 60

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
S = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
REL = '{http://schemas.openxmlformats.org/package/2006/relationships}'

CHUNK = 64 * 1024
ENCODING_DECLARATION = re.compile(rb'^\s*<\?xml[^>]*?encoding\s*=\s*["\']([^"\']+)["\']', re.IGNORECASE)


def check_directory(archive, limits):
    """The platform's directory check, repeated against what this archive object reports."""
    infos = archive.infolist()
    if len(infos) > limits['maxEntries']:
        raise Refused('zip_bomb')
    total = 0
    for info in infos:
        if info.flag_bits & 0x1:
            raise Refused('unreadable')
        if info.file_size > limits['maxEntryUncompressedBytes']:
            raise Refused('zip_bomb')
        if info.file_size > limits['ratioFloorBytes'] and info.file_size > max(info.compress_size, 1) * limits['maxEntryRatio']:
            raise Refused('zip_bomb')
        total += info.file_size
        if total > limits['maxTotalUncompressedBytes']:
            raise Refused('zip_bomb')


class Reader:
    def __init__(self, archive, limits, deadline):
        self.archive = archive
        self.limits = limits
        self.deadline = deadline
        self.inflated = 0

    def has(self, name):
        try:
            self.archive.getinfo(name)
            return True
        except KeyError:
            return False

    def bytes(self, name):
        """One part, inflated in chunks and counted as it comes out: what the header says is not what is trusted."""
        if time.monotonic() > self.deadline:
            raise Refused('timeout')
        try:
            info = self.archive.getinfo(name)
        except KeyError:
            raise Refused('unreadable')
        cap = self.limits['maxEntryUncompressedBytes']
        parts, got = [], 0
        with self.archive.open(info) as part:
            while True:
                chunk = part.read(CHUNK)
                if not chunk:
                    break
                got += len(chunk)
                self.inflated += len(chunk)
                if got > cap or self.inflated > self.limits['maxTotalUncompressedBytes']:
                    raise Refused('zip_bomb')
                parts.append(chunk)
        return b''.join(parts)

    def xml(self, name):
        data = self.bytes(name)
        if data[:2] in (b'\xff\xfe', b'\xfe\xff') or b'\x00' in data[:256]:
            raise Refused('unreadable')
        declared = ENCODING_DECLARATION.match(data[:512])
        if declared is not None and declared.group(1).lower() not in (b'utf-8', b'us-ascii'):
            raise Refused('unreadable')
        upper = data.upper()
        if b'<!DOCTYPE' in upper or b'<!ENTITY' in upper:
            raise Refused('unreadable')
        try:
            return ET.fromstring(data)
        except ET.ParseError:
            raise Refused('unreadable')


def cell_text(text):
    return re.sub(r'\s+', ' ', text or '').replace('|', '\\|').strip()


def table(rows):
    rows = [row[:MAX_COLUMNS] for row in rows[:MAX_ROWS] if any(cell for cell in row)]
    if not rows:
        return ''
    width = max(len(row) for row in rows)
    rows = [row + [''] * (width - len(row)) for row in rows]
    lines = ['| ' + ' | '.join(rows[0]) + ' |', '|' + ' --- |' * width]
    lines += ['| ' + ' | '.join(row) + ' |' for row in rows[1:]]
    return '\n'.join(lines)


def docx(reader):
    root = reader.xml('word/document.xml')
    body = root.find(W + 'body')
    out = []
    for block in (body if body is not None else []):
        if block.tag == W + 'p':
            text = ''.join((node.text or '') if node.tag == W + 't' else ' ' for node in block.iter() if node.tag in (W + 't', W + 'tab'))
            text = text.strip()
            if not text:
                continue
            style = block.find(f'{W}pPr/{W}pStyle')
            level = re.search(r'(\d)$', style.get(W + 'val', '')) if style is not None and 'heading' in style.get(W + 'val', '').lower() else None
            out.append(('#' * min(int(level.group(1)), 4) + ' ' if level else '') + text)
        elif block.tag == W + 'tbl':
            rows = []
            for row in block.iter(W + 'tr'):
                rows.append([cell_text(''.join(t.text or '' for t in cell.iter(W + 't'))) for cell in row.iter(W + 'tc')])
            rendered = table(rows)
            if rendered:
                out.append(rendered)
    return '\n\n'.join(out), 1, False


def column_index(ref):
    letters = re.match(r'[A-Z]+', ref or '')
    index = 0
    for char in (letters.group(0) if letters else 'A'):
        index = index * 26 + (ord(char) - 64)
    return index - 1


def xlsx(reader):
    shared = []
    if reader.has('xl/sharedStrings.xml'):
        for item in reader.xml('xl/sharedStrings.xml').iter(S + 'si'):
            shared.append(''.join(t.text or '' for t in item.iter(S + 't')))
    book = reader.xml('xl/workbook.xml')
    targets = {}
    if reader.has('xl/_rels/workbook.xml.rels'):
        for rel in reader.xml('xl/_rels/workbook.xml.rels').iter(REL + 'Relationship'):
            target = rel.get('Target', '').lstrip('/')
            targets[rel.get('Id')] = target if target.startswith('xl/') else 'xl/' + target
    out, sheets, truncated = [], 0, False
    for position, sheet in enumerate(book.iter(S + 'sheet')):
        name = sheet.get('name') or f'Sheet{position + 1}'
        part = targets.get(sheet.get(R + 'id')) or f'xl/worksheets/sheet{position + 1}.xml'
        if not reader.has(part):
            continue
        rows = []
        for row in reader.xml(part).iter(S + 'row'):
            if len(rows) >= MAX_ROWS:
                truncated = True
                break
            values = {}
            for cell in row.iter(S + 'c'):
                kind = cell.get('t')
                value = cell.find(S + 'v')
                if kind == 'inlineStr':
                    text = ''.join(t.text or '' for t in cell.iter(S + 't'))
                elif value is None or value.text is None:
                    continue
                elif kind == 's':
                    index = int(value.text) if value.text.isdigit() else -1
                    text = shared[index] if 0 <= index < len(shared) else ''
                elif kind == 'b':
                    text = 'TRUE' if value.text == '1' else 'FALSE'
                else:
                    text = value.text
                column = column_index(cell.get('r'))
                if 0 <= column < MAX_COLUMNS:
                    values[column] = cell_text(text)
            if values:
                rows.append([values.get(index, '') for index in range(max(values) + 1)])
        rendered = table(rows)
        if rendered:
            sheets += 1
            out.append(f'## {cell_text(name)}\n\n{rendered}')
    return '\n\n'.join(out), max(sheets, 1), truncated


def extract(kind, path, limits, deadline):
    """(text, pages, truncated) for the docx or xlsx at path."""
    try:
        with zipfile.ZipFile(path) as archive:
            check_directory(archive, limits)
            reader = Reader(archive, limits, deadline)
            return docx(reader) if kind == 'docx' else xlsx(reader)
    except zipfile.BadZipFile:
        raise Refused('unreadable')
