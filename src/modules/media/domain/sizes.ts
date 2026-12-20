// Which copy of a picture the media host makes (spec 4.2: the host "resizes").
// The spec names no widths, so the list is chosen here: nine steps that follow
// the usual breakpoints of a storefront (a thumbnail, a card, a phone, a
// laptop, a wide screen and its double density). A picture can therefore have
// at most nine copies, however many sizes are asked for, so the cache cannot
// be grown by choosing odd widths. The top step is 2048, half the side limit of
// an upload (4096): a storefront never shows a product picture wider.
import type { Size } from './readers.ts';

export const VARIANT_WIDTHS = [160, 320, 480, 640, 800, 1080, 1280, 1600, 2048] as const;

export interface SizeRequest {
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

const DIMENSION = /^[1-9][0-9]{0,4}$/u;

/** A size from the query: a whole number of pixels written in plain digits, or nothing. */
export function parseDimension(raw: string | undefined): number | undefined {
  return raw !== undefined && DIMENSION.test(raw) ? Number(raw) : undefined;
}

/**
 * The width of the copy to make for a request, or undefined when the picture
 * itself is the answer: no size asked, or the step that covers the request is
 * not smaller than the picture (a copy is never larger than what was stored).
 * A height is turned into the width it implies at the picture's proportions;
 * with both, the copy fits inside the box, so the narrower width wins. The
 * width is snapped up to the next step, so a copy is never smaller than asked.
 */
export function variantWidth(natural: Size, request: SizeRequest): number | undefined {
  const { width, height } = request;
  if (width === undefined && height === undefined) return undefined;
  const fromHeight = height === undefined ? undefined : Math.ceil((height * natural.width) / natural.height);
  const wanted = Math.min(width ?? Number.POSITIVE_INFINITY, fromHeight ?? Number.POSITIVE_INFINITY);
  const top = VARIANT_WIDTHS[VARIANT_WIDTHS.length - 1] ?? 0;
  const step = VARIANT_WIDTHS.find((candidate) => candidate >= wanted) ?? top;
  return step < natural.width ? step : undefined;
}
