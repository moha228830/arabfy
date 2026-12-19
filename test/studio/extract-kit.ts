// Shared by the extraction tests (spec §12.5, BLD-20): small real documents
// built in the test, hostile ones (a zip bomb, a lying zip directory, a PDF
// that takes forever), and a rig that runs the real extraction workshop.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { crc32, createDeflateRaw, deflateRawSync, deflateSync } from 'node:zlib';
import type { ExtractRunner } from '../../src/modules/studio/application/extract/index.ts';
import { createDockerApi } from '../../src/modules/studio/infra/workshop/docker-api.ts';
import { createExtractWorkshopFactory, createWorkshopExtractRunner, EXTRACT_OWNER_LABEL, EXTRACT_WORKSHOP_LABEL } from '../../src/modules/studio/infra/extract/index.ts';

export const EXTRACT_IMAGE = process.env['EXTRACT_TEST_IMAGE'] ?? 'arabfy-extract:dev';
export const docker = createDockerApi({ socketPath: '/var/run/docker.sock' });

export const MENU_PDF = new URL('./fixtures/extract/menu-ar.pdf', import.meta.url);
export const readMenuPdf = (): Uint8Array => new Uint8Array(readFileSync(MENU_PDF));

// ---- zip ----

export interface ZipEntry {
  readonly name: string;
  readonly data?: Uint8Array;
  readonly method?: 'store' | 'deflate';
  /** Already compressed bytes of an entry too big to hold: what they inflate to, and its crc. */
  readonly precompressed?: { readonly compressed: Uint8Array; readonly size: number; readonly crc: number };
  /** What the directory claims the inflated size is, when it lies. */
  readonly declaredSize?: number;
}

const u16 = (n: number): Buffer => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};

export function zipOf(entries: readonly ZipEntry[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    let stored: Uint8Array;
    let size: number;
    let crc: number;
    let method: number;
    if (entry.precompressed !== undefined) {
      stored = entry.precompressed.compressed;
      size = entry.precompressed.size;
      crc = entry.precompressed.crc;
      method = 8;
    } else {
      const data = entry.data ?? new Uint8Array();
      size = data.byteLength;
      crc = crc32(data);
      method = entry.method === 'store' ? 0 : 8;
      stored = method === 0 ? data : deflateRawSync(data);
    }
    const claimed = entry.declaredSize ?? size;
    const head = Buffer.concat([u16(20), u16(0x800), u16(method), u16(0), u16(0x21), u32(crc), u32(stored.byteLength), u32(claimed), u16(name.byteLength), u16(0), name]);
    local.push(Buffer.concat([u32(0x04034b50), head]), Buffer.from(stored));
    central.push(Buffer.concat([u32(0x02014b50), u16(20), head.subarray(0, 26), u16(0), u16(0), u16(0), u32(0), u32(offset), name]));
    offset += 4 + head.byteLength + stored.byteLength;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(directory.byteLength), u32(offset), u16(0)]);
  return Buffer.concat([...local, directory, end]);
}

/** A zip entry that inflates to `size` zero bytes, built in chunks so the test never holds them all. */
export async function zeroEntry(name: string, size: number): Promise<ZipEntry> {
  const deflate = createDeflateRaw({ level: 9 });
  const parts: Buffer[] = [];
  deflate.on('data', (chunk: Buffer) => parts.push(chunk));
  const finished = new Promise<void>((resolve, reject) => {
    deflate.on('end', resolve);
    deflate.on('error', reject);
  });
  const chunk = Buffer.alloc(1024 * 1024);
  let written = 0;
  let sum = 0;
  while (written < size) {
    const piece = Math.min(chunk.byteLength, size - written);
    const slice = piece === chunk.byteLength ? chunk : chunk.subarray(0, piece);
    sum = written === 0 ? crc32(slice) : crc32(slice, sum);
    if (!deflate.write(slice)) await new Promise((resolve) => deflate.once('drain', resolve));
    written += piece;
  }
  deflate.end();
  await finished;
  return { name, precompressed: { compressed: Buffer.concat(parts), size, crc: sum } };
}

// ---- Office ----

const xmlEscape = (text: string): string => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
const TYPES = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>';

export interface DocxBlock {
  readonly text?: string;
  readonly heading?: number;
  readonly table?: readonly (readonly string[])[];
}

export function docxXml(blocks: readonly DocxBlock[]): string {
  const body = blocks
    .map((block) => {
      if (block.table !== undefined) {
        const rows = block.table.map((row) => `<w:tr>${row.map((cell) => `<w:tc><w:p><w:r><w:t>${xmlEscape(cell)}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`);
        return `<w:tbl>${rows.join('')}</w:tbl>`;
      }
      const style = block.heading === undefined ? '' : `<w:pPr><w:pStyle w:val="Heading${block.heading}"/></w:pPr>`;
      return `<w:p>${style}<w:r><w:t>${xmlEscape(block.text ?? '')}</w:t></w:r></w:p>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
}

export const docxOf = (blocks: readonly DocxBlock[], extra: readonly ZipEntry[] = []): Buffer =>
  zipOf([{ name: '[Content_Types].xml', data: Buffer.from(TYPES) }, { name: 'word/document.xml', data: Buffer.from(docxXml(blocks)) }, ...extra]);

export function xlsxOf(sheet: string, rows: readonly (readonly (string | number)[])[]): Buffer {
  const shared: string[] = [];
  const cells = rows.map((row, r) => {
    const items = row.map((value, c) => {
      const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
      if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`;
      shared.push(value);
      return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`;
    });
    return `<row r="${r + 1}">${items.join('')}</row>`;
  });
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return zipOf([
    { name: '[Content_Types].xml', data: Buffer.from(TYPES) },
    { name: 'xl/workbook.xml', data: Buffer.from(`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="${xmlEscape(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>') },
    { name: 'xl/sharedStrings.xml', data: Buffer.from(`<sst xmlns="${ns}">${shared.map((s) => `<si><t>${xmlEscape(s)}</t></si>`).join('')}</sst>`) },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(`<worksheet xmlns="${ns}"><sheetData>${cells.join('')}</sheetData></worksheet>`) },
  ]);
}

// ---- PDF that is small on disk and endless to read ----

/** One page whose content stream draws `chars` characters in lines of 100: a few KB of file, a very long read. */
export function endlessPdf(chars: number): Buffer {
  const line = `(${'a'.repeat(100)}) Tj T*`;
  const body = `BT /F1 8 Tf 10 780 Td 9 TL\n${Array.from({ length: Math.floor(chars / 100) }, () => line).join('\n')}\nET`;
  const stream = deflateSync(Buffer.from(body));
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  const offsets: number[] = [];
  let length = parts[0]?.byteLength ?? 0;
  objects.forEach((object, index) => {
    const chunk = object === null
      ? Buffer.concat([Buffer.from(`${index + 1} 0 obj\n<< /Length ${stream.byteLength} /Filter /FlateDecode >>\nstream\n`), stream, Buffer.from('\nendstream\nendobj\n')])
      : Buffer.from(`${index + 1} 0 obj\n${object}\nendobj\n`);
    offsets.push(length);
    parts.push(chunk);
    length += chunk.byteLength;
  });
  const table = offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}

// ---- the real workshop ----

export interface ExtractRig {
  readonly runner: ExtractRunner;
  readonly owner: string;
  /** How many workshops this rig has been asked for. */
  workshops(): number;
  /** Workshop containers of this rig that still exist. */
  leftovers(): Promise<number>;
  sweep(): Promise<number>;
}

export function extractRig(label: string): ExtractRig {
  const owner = `test-${label}-${randomBytes(4).toString('hex')}`;
  const factory = createExtractWorkshopFactory({ image: EXTRACT_IMAGE, owner });
  let asked = 0;
  const real = createWorkshopExtractRunner(async () => {
    asked++;
    return factory.create();
  });
  return {
    runner: real,
    owner,
    workshops: () => asked,
    leftovers: async () => (await docker.list([`${EXTRACT_WORKSHOP_LABEL}=true`, `${EXTRACT_OWNER_LABEL}=${owner}`])).length,
    sweep: () => factory.sweep(),
  };
}
