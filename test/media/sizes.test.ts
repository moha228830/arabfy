// Which copy of a picture the media host makes (spec 4.2: the host "resizes").
// The spec fixes no widths, so the list is chosen here: nine steps that follow
// the usual breakpoints of a storefront (a thumbnail, a card, a phone, a
// laptop, a large screen and its double density), so one picture can have at
// most nine copies however many sizes are asked for.
import { describe, expect, it } from 'vitest';
import { parseDimension, variantWidth, VARIANT_WIDTHS } from '../../src/modules/media/domain/sizes.ts';

describe('the allow-list', () => {
  it('is nine rising widths from 160 to 2048', () => {
    expect([...VARIANT_WIDTHS]).toEqual([160, 320, 480, 640, 800, 1080, 1280, 1600, 2048]);
  });
});

describe('parseDimension: a number in the query is a whole number of pixels or nothing', () => {
  it.each([
    ['300', 300],
    ['1', 1],
    ['4096', 4096],
    ['99999', 99999],
  ])('reads %s', (raw, expected) => {
    expect(parseDimension(raw)).toBe(expected);
  });

  it.each([undefined, '', '0', '-5', '1.5', '1e3', '0x10', ' 300', '300 ', 'abc', '300px', '+300', '١٢٣', '100000', '99999999999999999999'])('ignores %j', (raw) => {
    expect(parseDimension(raw)).toBeUndefined();
  });
});

describe('variantWidth: the width of the copy to make, or undefined when the original is the answer', () => {
  const big = { width: 2000, height: 1000 };

  it('snaps a width up to the next step, so the copy is never smaller than asked', () => {
    expect(variantWidth(big, { width: 1 })).toBe(160);
    expect(variantWidth(big, { width: 160 })).toBe(160);
    expect(variantWidth(big, { width: 161 })).toBe(320);
    expect(variantWidth(big, { width: 300 })).toBe(320);
    expect(variantWidth(big, { width: 1081 })).toBe(1280);
    expect(variantWidth(big, { width: 1600 })).toBe(1600);
  });

  it('never upscales: when the step is not smaller than the picture, the picture is sent', () => {
    expect(variantWidth(big, { width: 2048 })).toBeUndefined();
    expect(variantWidth(big, { width: 5000 })).toBeUndefined();
    expect(variantWidth({ width: 300, height: 300 }, { width: 320 })).toBeUndefined();
    expect(variantWidth({ width: 480, height: 300 }, { width: 480 })).toBeUndefined();
    expect(variantWidth({ width: 481, height: 300 }, { width: 480 })).toBe(480);
    expect(variantWidth({ width: 100, height: 100 }, { width: 50 })).toBeUndefined();
  });

  it('turns a height into the width it implies, then snaps that', () => {
    expect(variantWidth(big, { height: 100 })).toBe(320); // 200 wide at 2:1
    expect(variantWidth(big, { height: 240 })).toBe(480);
    expect(variantWidth({ width: 1000, height: 2000 }, { height: 1200 })).toBe(640); // 600 wide at 1:2
  });

  it('given both, fits inside the box: the narrower of the two widths', () => {
    expect(variantWidth(big, { width: 600, height: 100 })).toBe(320);
    expect(variantWidth(big, { width: 200, height: 900 })).toBe(320);
  });

  it('is the original when no size is asked', () => {
    expect(variantWidth(big, {})).toBeUndefined();
  });
});
