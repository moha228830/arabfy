// check_theme reads the pictures the way the platform's gate does: the bytes go into the gate input, so the model's
// own check and the gate's verdict on the saved version agree about a broken image (b7).
import { describe, expect, it } from 'vitest';
import { toGateInput } from '../../src/modules/studio/application/tools/theme-input.ts';

const JPG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

describe('check_theme input', () => {
  it('carries the bytes of an image beside its description', () => {
    const result = toGateInput([
      { path: 'layout/theme.liquid', content: '{{ content_for_layout }}', encoding: 'utf8' },
      { path: 'assets/hero.jpg', content: Buffer.from(JPG).toString('base64'), encoding: 'base64' },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.input.binaries['assets/hero.jpg']).toEqual({ bytes: JPG.byteLength, sniff: 'jpeg' });
    expect(Object.keys(result.input.binaryContents ?? {})).toEqual(['assets/hero.jpg']);
    expect(Buffer.from(result.input.binaryContents?.['assets/hero.jpg'] ?? []).equals(Buffer.from(JPG))).toBe(true);
  });
});
