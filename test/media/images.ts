// The smallest valid-looking files of every format the media module accepts,
// built byte by byte. Each carries real dimensions in the place the format
// keeps them, and `padTo` appends bytes so a test can make a file of an exact
// size. They are headers, which is what the header rules read; a decoder finds
// no pixels in them. The one exception is `png`: up to a million pixels it is a
// real picture, because most tests upload a PNG and an upload is decoded and
// re-encoded. Real pictures of every format, and photos with metadata, are in
// real.ts (made with sharp).

import { crc32, deflateSync } from 'node:zlib';

function u32be(n: number): number[] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}
const u16be = (n: number): number[] => [(n >>> 8) & 255, n & 255];
const u16le = (n: number): number[] => [n & 255, (n >>> 8) & 255];
const u24le = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const u32le = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const ascii = (text: string): number[] => Array.from(text, (c) => c.charCodeAt(0));

export function pad(bytes: readonly number[], padTo: number | undefined): Uint8Array {
  const out = new Uint8Array(Math.max(bytes.length, padTo ?? 0));
  out.set(bytes);
  return out;
}

const REAL_PNG_PIXELS = 1_000_000;

/** One PNG chunk: length, type, data and the CRC of type and data. */
function pngChunk(type: string, data: Uint8Array): number[] {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  return [...u32be(data.length), ...body, ...u32be(crc32(body))];
}

/** A real, decodable PNG (opaque, one colour a size picks), with an optional private chunk to reach `padTo` bytes. */
function realPng(width: number, height: number, padTo: number | undefined): Uint8Array {
  const row = Buffer.alloc(1 + width * 3, (width * 31 + height * 17) & 255);
  row[0] = 0;
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const ihdr = pngChunk('IHDR', Uint8Array.from([...u32be(width), ...u32be(height), 8, 2, 0, 0, 0]));
  const idat = pngChunk('IDAT', deflateSync(raw));
  const iend = pngChunk('IEND', new Uint8Array());
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...ihdr, ...idat];
  const filler = padTo === undefined ? [] : pngChunk('prVt', new Uint8Array(Math.max(0, padTo - head.length - iend.length - 12)));
  return Uint8Array.from([...head, ...filler, ...iend]);
}

export function png(width: number, height: number, padTo?: number): Uint8Array {
  if (width * height <= REAL_PNG_PIXELS) return realPng(width, height, padTo);
  const ihdr = [...u32be(13), ...ascii('IHDR'), ...u32be(width), ...u32be(height), 8, 6, 0, 0, 0, 0, 0, 0, 0];
  const iend = [...u32be(0), ...ascii('IEND'), 0xae, 0x42, 0x60, 0x82];
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...ihdr];
  // Padding sits before IEND, as a text chunk would.
  const filler = padTo === undefined ? [] : zeros(Math.max(0, padTo - head.length - iend.length));
  return pad([...head, ...filler, ...iend], undefined);
}

export function jpeg(width: number, height: number, options: { readonly progressive?: boolean; readonly padTo?: number } = {}): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  // A Huffman table segment: its marker (FFC4) must not be taken for a frame header.
  const dht = [0xff, 0xc4, 0x00, 0x04, 0x00, 0x00];
  const sof = [0xff, options.progressive === true ? 0xc2 : 0xc0, 0x00, 0x11, 8, ...u16be(height), ...u16be(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  const sos = [0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0];
  const eoi = [0xff, 0xd9];
  const head = [0xff, 0xd8, ...app0, ...dht, ...sof, ...sos];
  const filler = options.padTo === undefined ? [] : zeros(Math.max(0, options.padTo - head.length - eoi.length), 0x11);
  return pad([...head, ...filler, ...eoi], undefined);
}

export function gif(width: number, height: number): Uint8Array {
  return pad([...ascii('GIF89a'), ...u16le(width), ...u16le(height), 0, 0, 0, 0x3b], undefined);
}

export function webpLossy(width: number, height: number): Uint8Array {
  const chunk = [0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, ...u16le(width), ...u16le(height), 0, 0];
  const body = [...ascii('WEBP'), ...ascii('VP8 '), ...u32le(chunk.length), ...chunk];
  return pad([...ascii('RIFF'), ...u32le(body.length), ...body], undefined);
}

export function webpLossless(width: number, height: number): Uint8Array {
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  const chunk = [0x2f, ...u32le(bits), 0, 0, 0];
  const body = [...ascii('WEBP'), ...ascii('VP8L'), ...u32le(chunk.length), ...chunk];
  return pad([...ascii('RIFF'), ...u32le(body.length), ...body], undefined);
}

export function webpExtended(width: number, height: number): Uint8Array {
  const chunk = [0, 0, 0, 0, ...u24le(width - 1), ...u24le(height - 1)];
  const body = [...ascii('WEBP'), ...ascii('VP8X'), ...u32le(chunk.length), ...chunk];
  return pad([...ascii('RIFF'), ...u32le(body.length), ...body], undefined);
}

function box(type: string, payload: readonly number[]): number[] {
  return [...u32be(8 + payload.length), ...ascii(type), ...payload];
}

/** AVIF: an ISO box file whose `ispe` boxes (inside meta > iprp > ipco) hold the sizes. */
export function avif(width: number, height: number, extraSizes: readonly (readonly [number, number])[] = []): Uint8Array {
  const ftyp = box('ftyp', [...ascii('avif'), 0, 0, 0, 0, ...ascii('avif'), ...ascii('mif1')]);
  const ispe = (w: number, h: number): number[] => box('ispe', [0, 0, 0, 0, ...u32be(w), ...u32be(h)]);
  const ipco = box('ipco', [...box('pixi', [0, 0, 0, 0, 3, 8, 8, 8]), ...ispe(width, height), ...extraSizes.flatMap(([w, h]) => ispe(w, h))]);
  const meta = box('meta', [0, 0, 0, 0, ...box('hdlr', zeros(24, 0)), ...box('iprp', ipco)]);
  return pad([...ftyp, ...meta, ...box('mdat', [0, 0, 0, 0])], undefined);
}

export function woff2(padTo = 64, options: { readonly lengthField?: number } = {}): Uint8Array {
  const total = Math.max(48, padTo);
  const header = [...ascii('wOF2'), 0, 1, 0, 0, ...u32be(options.lengthField ?? total), ...u16be(1), ...u16be(0), ...u32be(100), ...u32be(total - 48), 1, 0, 0, 0];
  return pad(header, total);
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

export const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>';
export const svg = (): Uint8Array => encode(SVG_TEXT);
export const svgWithProlog = (): Uint8Array => encode(`﻿  \n<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x">\n<!-- c -->${SVG_TEXT}`);
export const svgUpperCase = (): Uint8Array => encode(SVG_TEXT.toUpperCase());
export function svgUtf16(): Uint8Array {
  const out = new Uint8Array(2 + SVG_TEXT.length * 2);
  out.set([0xff, 0xfe]);
  for (let i = 0; i < SVG_TEXT.length; i += 1) out[2 + i * 2] = SVG_TEXT.charCodeAt(i);
  return out;
}
export const html = (): Uint8Array => encode('<html><body><script>alert(1)</script></body></html>');
export const exe = (): Uint8Array => pad([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0, 0xff, 0xff, 0, 0], 64);

export const zeros = (length: number, value = 0): number[] => Array.from({ length }, () => value);
