// A theme's own binary assets (images, fonts) reach the browser through the
// gate's readBinary, and a binary the gate cannot read is a broken image, not a
// silent pass.
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { createGateDeps, createPlaywrightChecks, runGate, sniffBinary } from '../../src/modules/themes/infra/gate/index.ts';
import { baseTheme, browserTestRenderer, codesOf, edit, failed, prependTo } from './fixtures/gate/helpers.ts';

const SAMPLE_PNG = new URL('../../themes/sample-media/amber.png', import.meta.url);

let bytes: Uint8Array;
const readBinary = (path: string): Promise<Uint8Array | undefined> => Promise.resolve(path === 'assets/pic.png' ? bytes : undefined);

let renderer: ReturnType<typeof browserTestRenderer>;
let theme: GateInput;
beforeAll(async () => {
  renderer = browserTestRenderer();
  bytes = await readFile(SAMPLE_PNG);
  const base = await baseTheme();
  theme = edit(prependTo(base, 'sections/hero.liquid', "<img src=\"{{ 'pic.png' | asset_url }}\" alt=\"\" width=\"40\" height=\"40\">"), {
    binaries: { 'assets/pic.png': { bytes: bytes.byteLength, sniff: sniffBinary(bytes) } },
  });
}, 60_000);
afterAll(async () => {
  await renderer.close();
});

describe('binary theme assets in the browser', () => {
  it('serves a theme image from readBinary, and the page passes', async () => {
    const result = await runGate(theme, createGateDeps({ renderer, browser: createPlaywrightChecks(), readBinary }));
    expect(failed(result)).toEqual([]);
    expect(result.passed).toBe(true);
  }, 170_000);

  // The way a build's generated picture reaches the home page: named in the hero's image setting with no version.
  it("draws a picture an image setting names as the theme's own file, and refuses the name of a file never made", async () => {
    const base = await baseTheme();
    const index = (name: string): string => (base.files['templates/index.json'] ?? '').replace('"settings": { "layout": "overlay" }', `"settings": { "layout": "overlay", "image": { "src": "/assets/${name}", "alt": "", "width": 40, "height": 40 } }`);
    expect(index('pic.png')).toContain('/assets/pic.png');
    const made = edit(base, { set: { 'templates/index.json': index('pic.png') }, binaries: { 'assets/pic.png': { bytes: bytes.byteLength, sniff: sniffBinary(bytes) } } });
    const result = await runGate(made, createGateDeps({ renderer, browser: createPlaywrightChecks(), readBinary }));
    expect(failed(result)).toEqual([]);
    expect(result.passed).toBe(true);

    const never = await runGate(edit(base, { set: { 'templates/index.json': index('absent.png') } }), createGateDeps({ renderer, browser: createPlaywrightChecks(), readBinary }));
    expect(codesOf(never, 'b4')).toContain('b4.image_missing');
  }, 340_000);

  it('fails b7 when the gate cannot read the file it was told about', async () => {
    const result = await runGate(theme, createGateDeps({ renderer, browser: createPlaywrightChecks() }));
    expect(failed(result)).toEqual(['b7']);
    expect(codesOf(result, 'b7')).toContain('b7.broken_image');
  }, 170_000);

  it("serves the run's own bytes with no readBinary at all, and the published baseline its own", async () => {
    const own = { 'assets/pic.png': bytes };
    const stored: GateInput = { ...theme, binaryContents: own };
    const result = await runGate(stored, createGateDeps({ renderer, browser: createPlaywrightChecks() }));
    expect(failed(result)).toEqual([]);
    expect(result.passed).toBe(true);

    // The published version is checked in the browser too; its pictures are its own, not the new version's.
    const withBaseline: GateInput = { ...stored, publishedFiles: stored.files, publishedBinaries: own };
    const again = await runGate(withBaseline, createGateDeps({ renderer, browser: createPlaywrightChecks() }));
    expect(failed(again)).toEqual([]);
  }, 170_000);
});
