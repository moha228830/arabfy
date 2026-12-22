// The workshop's tool client (docker/workshop/arabfy-tools.mjs), the very file
// baked into the image, run as dsh runs it: a child process speaking JSON-RPC
// over stdio, against a tool door speaking the types of
// src/modules/studio/domain/tools.ts. Proves the plain-JavaScript client and the
// typed wire agree, and that the client is a thin one: it sends only contract
// files, writes only under assets/, and trusts nothing it is told.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_IMAGES_PER_CALL,
  TOOL_NAMES,
  toolPath,
  type GenerateImagesResponse,
} from '../../src/modules/studio/domain/tools.ts';
import { ToolDoor } from '../support/tool-door.ts';
import { asCheckRequest, asGenerateRequest } from '../support/tool-wire.ts';
import { z } from 'zod';

const reply = z.object({
  id: z.number().nullable(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});
type Reply = z.infer<typeof reply>;

const callResult = z.object({ content: z.array(z.object({ text: z.string() })), isError: z.boolean() });
const initResult = z.object({ protocolVersion: z.string(), serverInfo: z.object({ name: z.string() }), instructions: z.string() });
const toolsResult = z.object({ tools: z.array(z.object({ name: z.string(), description: z.string(), inputSchema: z.object({ type: z.string() }) })) });

const SCRIPT = fileURLToPath(new URL('../../docker/workshop/arabfy-tools.mjs', import.meta.url));
const TOKEN = 'door-token-abc123';

class Client {
  private readonly child: ChildProcessWithoutNullStreams;
  private buffer = '';
  private readonly waiting = new Map<number, (message: Reply) => void>();
  private nextId = 1;

  constructor(cwd: string, env: Record<string, string>) {
    this.child = spawn('node', [SCRIPT], { cwd, env: { PATH: process.env['PATH'] ?? '', ...env } });
    this.child.stdout.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      for (;;) {
        const at = this.buffer.indexOf('\n');
        if (at === -1) break;
        const line = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + 1);
        const message = reply.parse(JSON.parse(line));
        const id = message.id;
        if (id === null) continue;
        const resolve = this.waiting.get(id);
        this.waiting.delete(id);
        resolve?.(message);
      }
    });
  }
  request(method: string, params?: unknown): Promise<Reply> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
  /** A tool call's text and error flag. */
  async call(name: string, args: unknown = {}): Promise<{ text: string; isError: boolean }> {
    const answer = await this.request('tools/call', { name, arguments: args });
    const result = callResult.parse(answer.result);
    return { text: result.content.map((block) => block.text).join('\n'), isError: result.isError };
  }
  raw(line: string): void {
    this.child.stdin.write(`${line}\n`);
  }
  async exit(): Promise<number | null> {
    this.child.stdin.end();
    return new Promise((resolve) => { this.child.on('exit', resolve); });
  }
  kill(): void {
    this.child.kill();
  }
}

let door: ToolDoor;
let dir: string;
let client: Client;

async function put(file: string, content: string | Buffer): Promise<void> {
  await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
  await writeFile(path.join(dir, file), content);
}

function start(env: Record<string, string> = { ARABFY_TOOLS_URL: door.urlFrom('http://127.0.0.1'), ARABFY_DOOR_TOKEN: TOKEN }): void {
  client = new Client(dir, env);
}

beforeEach(async () => {
  door = new ToolDoor();
  await door.start();
  dir = await mkdtemp(path.join(tmpdir(), 'arabfy-tools-'));
});

afterEach(async () => {
  client.kill();
  await door.stop();
  await rm(dir, { recursive: true, force: true });
});

describe('the MCP handshake', () => {
  it('answers initialize with the offered protocol, a name, and the tool law', async () => {
    start();
    const answer = await client.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'dsh', version: '1' } });
    const result = initResult.parse(answer.result);
    expect(result.protocolVersion).toBe('2025-11-25');
    expect(result.serverInfo.name).toBe('arabfy');
    expect(result.instructions).toContain('check_theme');
  });

  it('names an older protocol when it is offered one it does not know', async () => {
    start();
    const answer = await client.request('initialize', { protocolVersion: '2099-01-01' });
    expect(initResult.parse(answer.result).protocolVersion).toBe('2025-06-18');
  });

  it('lists exactly the three tools of the domain, each with an object schema', async () => {
    start();
    const answer = await client.request('tools/list');
    const { tools } = toolsResult.parse(answer.result);
    expect(tools.map((tool) => tool.name).toSorted()).toEqual([...TOOL_NAMES].toSorted());
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.description.length).toBeGreaterThan(20);
    }
  });

  it('rejects an unknown method, an unknown tool and unparseable input without dying', async () => {
    start();
    expect((await client.request('resources/list')).error?.code).toBe(-32601);
    expect((await client.request('tools/call', { name: 'rm_rf' })).error?.code).toBe(-32602);
    client.raw('{not json');
    expect((await client.request('ping')).result).toEqual({});
  });

  it('exits when the client closes stdin', async () => {
    start();
    expect(await client.exit()).toBe(0);
  });
});

describe('look_at_pages', () => {
  const content = z.object({ content: z.array(z.object({ type: z.string(), text: z.string().optional(), data: z.string().optional(), mimeType: z.string().optional() })), isError: z.boolean() });
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]);

  it('sends the contract files like check_theme and hands the model each picture as MCP image content after a line saying what it shows', async () => {
    await put('layout/theme.liquid', '<html>{{ content_for_layout }}</html>');
    await put('assets/theme.css', 'body{}');
    await put('notes.txt', 'x');
    door.handler = () => ({
      status: 200,
      json: { ok: true, looksLeft: 2, shots: [{ label: 'home page, desktop (1440 px wide)', contentType: 'image/jpeg', dataBase64: JPEG.toString('base64') }, { label: 'home page, phone (390 px wide)', contentType: 'image/jpeg', dataBase64: JPEG.toString('base64') }] },
    });
    start();

    const answer = content.parse((await client.request('tools/call', { name: 'look_at_pages', arguments: {} })).result);

    expect(answer.isError).toBe(false);
    expect(door.seen).toHaveLength(1);
    expect(door.seen[0]?.tool).toBe('look_at_pages');
    expect(door.seen[0]?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(asCheckRequest(door.seen[0]?.body).files.map((file) => file.path).toSorted()).toEqual(['assets/theme.css', 'layout/theme.liquid']);
    expect(answer.content.map((block) => block.type)).toEqual(['text', 'text', 'image', 'text', 'image']);
    expect(answer.content[0]?.text).toContain('2');
    expect(answer.content[1]?.text).toBe('home page, desktop (1440 px wide)');
    expect(answer.content[2]).toEqual({ type: 'image', data: JPEG.toString('base64'), mimeType: 'image/jpeg' });
  });

  it('gives a refusal, or the reason a theme does not draw, as text and an error, with no image', async () => {
    await put('layout/theme.liquid', 'x');
    door.handler = () => ({ status: 200, json: { ok: false, looksLeft: 0, message: 'This job has used its 3 looks.' } });
    start();
    const answer = content.parse((await client.request('tools/call', { name: 'look_at_pages', arguments: {} })).result);
    expect(answer.isError).toBe(true);
    expect(answer.content).toEqual([{ type: 'text', text: 'This job has used its 3 looks.' }]);
  });

  it('says so, as an error, when the door is unavailable', async () => {
    door.handler = () => ({ status: 503, json: { error: { code: 'look.unavailable', message: 'look.unavailable' } } });
    start();
    const answer = content.parse((await client.request('tools/call', { name: 'look_at_pages', arguments: {} })).result);
    expect(answer.isError).toBe(true);
    expect(answer.content[0]?.text).toContain('503');
  });
});

describe('check_theme', () => {
  it('sends the contract files and only those, text as utf8 and binaries as base64, with the job token', async () => {
    await put('layout/theme.liquid', '<html>{{ content_for_layout }}</html>');
    await put('templates/index.json', '{"sections":{},"order":[]}');
    await put('sections/hero.liquid', '<h1>مرحبا</h1>');
    await put('assets/theme.css', 'body{}');
    await put('assets/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    // None of these belong to the theme: refused client-side, never sent.
    await put('assets/icon.svg', '<svg/>');
    await put('assets/script.php', '<?php');
    await put('.agents/skills/build-theme/SKILL.md', 'skill');
    await put('node_modules/x/index.js', 'x');
    await put('notes.txt', 'x');
    await symlink('/etc/passwd', path.join(dir, 'assets/link.png'));
    door.handler = () => ({ status: 200, json: { passed: true, problems: [] } });
    start();

    const result = await client.call('check_theme');

    expect(result.isError).toBe(false);
    expect(result.text).toContain('✓');
    expect(door.seen).toHaveLength(1);
    expect(door.seen[0]?.tool).toBe(path.posix.basename(toolPath('check_theme')));
    expect(door.seen[0]?.authorization).toBe(`Bearer ${TOKEN}`);
    const request = asCheckRequest(door.seen[0]?.body);
    expect(request.files.map((file) => file.path).toSorted()).toEqual([
      'assets/logo.png', 'assets/theme.css', 'layout/theme.liquid', 'sections/hero.liquid', 'templates/index.json',
    ]);
    const logo = request.files.find((file) => file.path === 'assets/logo.png');
    expect(logo).toEqual({ path: 'assets/logo.png', encoding: 'base64', content: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') });
    expect(request.files.find((file) => file.path === 'sections/hero.liquid')?.content).toBe('<h1>مرحبا</h1>');
    // What it left out is said, so the model is not told "all good" about files nobody checked.
    expect(result.text).toContain('assets/icon.svg');
  });

  it('reports the gate\'s problems with code, file and message, as an error', async () => {
    await put('layout/theme.liquid', 'x');
    door.handler = () => ({
      status: 200,
      json: { passed: false, problems: [{ code: 'b3.tag_not_allowed', file: 'sections/hero.liquid', message: '`include` is not allowed' }, { code: 'b10.missing_key', message: 'cart.title' }] },
    });
    start();
    const result = await client.call('check_theme');
    expect(result.isError).toBe(true);
    expect(result.text).toContain('b3.tag_not_allowed [sections/hero.liquid]: `include` is not allowed');
    expect(result.text).toContain('b10.missing_key: cart.title');
    expect(result.text).toContain('2');
  });

  it('says so plainly when the door refuses the token, instead of failing silently', async () => {
    door.handler = () => ({ status: 401, json: { error: { code: 'token_revoked', message: 'the job token is no longer valid' } } });
    start();
    const result = await client.call('check_theme');
    expect(result.isError).toBe(true);
    expect(result.text).toContain('401');
    expect(result.text).toContain('the job token is no longer valid');
  });

  it('says so when the door is unreachable', async () => {
    start({ ARABFY_TOOLS_URL: 'http://127.0.0.1:1/tools', ARABFY_DOOR_TOKEN: TOKEN });
    const result = await client.call('check_theme');
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/did not answer/);
  });

  it('says so when the workshop has no door configured, and sends nothing', async () => {
    start({});
    const result = await client.call('check_theme');
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/not configured/);
    expect(door.seen).toEqual([]);
  });
});

describe('generate_images', () => {
  const png = Buffer.from('fake-png-bytes');
  const ok = (out: string): GenerateImagesResponse['results'][number] => ({ out, ok: true, contentType: 'image/png', dataBase64: png.toString('base64') });

  it('writes each image under assets/ at the path asked, and says how to use it', async () => {
    door.handler = (_tool, body) => ({ status: 200, json: { results: asGenerateRequest(body).images.map((image) => ok(image.out)) } });
    start();
    const result = await client.call('generate_images', {
      images: [{ prompt: 'a gold perfume bottle on marble', out: 'assets/hero.png', shape: 'wide' }, { prompt: 'rose petals', out: 'assets/img/rose.png' }],
    });
    expect(result.isError).toBe(false);
    expect(await readFile(path.join(dir, 'assets/hero.png'))).toEqual(png);
    expect(await readFile(path.join(dir, 'assets/img/rose.png'))).toEqual(png);
    expect(result.text).toContain("{{ 'hero.png' | asset_url }}");
    const sent = asGenerateRequest(door.seen[0]?.body);
    expect(sent.images).toEqual([
      { prompt: 'a gold perfume bottle on marble', out: 'assets/hero.png', shape: 'wide' },
      { prompt: 'rose petals', out: 'assets/img/rose.png', shape: 'square' },
    ]);
  });

  it.each([
    ['a path outside assets/', { prompt: 'x', out: 'sections/x.png' }],
    ['a parent-directory path', { prompt: 'x', out: 'assets/../layout/x.png' }],
    ['an absolute path', { prompt: 'x', out: '/etc/x.png' }],
    ['an extension that is not an image (svg)', { prompt: 'x', out: 'assets/x.svg' }],
    ['an empty prompt', { prompt: '  ', out: 'assets/x.png' }],
  ])('refuses %s before any request leaves', async (_why, image) => {
    door.handler = () => ({ status: 200, json: { results: [] } });
    start();
    const result = await client.call('generate_images', { images: [image] });
    expect(result.isError).toBe(true);
    expect(door.seen).toEqual([]);
  });

  it('refuses more images than one call may carry, and two images for one file', async () => {
    start();
    const many = Array.from({ length: MAX_IMAGES_PER_CALL + 1 }, (_, index) => ({ prompt: 'x', out: `assets/${String(index)}.png` }));
    expect((await client.call('generate_images', { images: many })).isError).toBe(true);
    const twice = [{ prompt: 'a', out: 'assets/a.png' }, { prompt: 'b', out: 'assets/a.png' }];
    expect((await client.call('generate_images', { images: twice })).isError).toBe(true);
    expect(door.seen).toEqual([]);
  });

  it('does not let one failed image drop its sisters', async () => {
    door.handler = (_tool, body) => {
      const [first, second] = asGenerateRequest(body).images;
      return { status: 200, json: { results: [ok(first?.out ?? ''), { out: second?.out ?? '', ok: false, detail: 'budget reached' }] } };
    };
    start();
    const result = await client.call('generate_images', { images: [{ prompt: 'a', out: 'assets/a.png' }, { prompt: 'b', out: 'assets/b.png' }] });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('budget reached');
    expect((await stat(path.join(dir, 'assets/a.png'))).isFile()).toBe(true);
    await expect(stat(path.join(dir, 'assets/b.png'))).rejects.toThrow();
  });

  it('is an error when every image failed, and writes nothing a door did not send', async () => {
    door.handler = (_tool, body) => ({ status: 200, json: { results: asGenerateRequest(body).images.map((image) => ({ out: image.out, ok: false as const, detail: 'provider down' })) } });
    start();
    const result = await client.call('generate_images', { images: [{ prompt: 'a', out: 'assets/a.png' }] });
    expect(result.isError).toBe(true);
    await expect(stat(path.join(dir, 'assets/a.png'))).rejects.toThrow();
  });

  it('writes only the files it asked for: a door answering for another path changes nothing', async () => {
    door.handler = () => ({ status: 200, json: { results: [ok('../../etc/evil.png'), ok('assets/other.png')] } });
    start();
    const result = await client.call('generate_images', { images: [{ prompt: 'a', out: 'assets/a.png' }] });
    expect(result.isError).toBe(true);
    await expect(stat(path.join(dir, 'assets/other.png'))).rejects.toThrow();
  });
});

describe('product_images', () => {
  const PRODUCT = '0192f0a0-0000-7000-8000-0000000000b1';

  it('forwards the pictures asked for with the job token and tells what the door attached, writing nothing to the theme', async () => {
    door.handler = () => ({ status: 200, json: { results: [{ productId: PRODUCT, ok: true, mediaId: 'm1', pictures: 1 }] } });
    start();
    const asked = { images: [{ productId: PRODUCT, prompt: 'a mug', shape: 'square', altEn: 'A mug' }] };
    const result = await client.call('product_images', asked);
    expect(result.isError).toBe(false);
    expect(result.text).toContain(PRODUCT);
    expect(door.seen[0]).toMatchObject({ tool: 'product_images', authorization: `Bearer ${TOKEN}`, body: asked });
    await expect(stat(path.join(dir, 'assets'))).rejects.toThrow();
  });

  it('is an error when the door refuses, with the door\'s own code so the model sees why', async () => {
    door.handler = () => ({ status: 403, json: { error: { code: 'actor.not_own_draft', message: 'actor.not_own_draft {"item":1}' } } });
    start();
    const result = await client.call('product_images', { images: [{ productId: PRODUCT, prompt: 'a mug' }] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('actor.not_own_draft');
  });

  it('asks for its pictures in the schema the door reads: a product id and an English prompt, at most 8', async () => {
    start();
    const full = z.object({ tools: z.array(z.object({ name: z.string(), description: z.string(), inputSchema: z.looseObject({ type: z.string() }) })) });
    const one = full.parse((await client.request('tools/list')).result).tools.find((tool) => tool.name === 'product_images');
    const schema = JSON.stringify(one);
    expect(schema).toContain('productId');
    expect(schema).toContain('"maxItems":8');
    expect(one?.description).toContain('product');
  });
});

describe('read_store', () => {
  it('returns the door\'s summary as text', async () => {
    door.handler = () => ({ status: 200, json: { summary: 'المتجر: عطر الشرق\nالمنتجات: 12' } });
    start();
    const result = await client.call('read_store');
    expect(result).toEqual({ text: 'المتجر: عطر الشرق\nالمنتجات: 12', isError: false });
    expect(door.seen[0]?.body).toEqual({});
    expect(door.seen[0]?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('is an error when the door refuses', async () => {
    door.handler = () => ({ status: 403, json: { error: { code: 'scope', message: 'the job has no theme scope' } } });
    start();
    const result = await client.call('read_store');
    expect(result.isError).toBe(true);
    expect(result.text).toContain('403');
  });
});
