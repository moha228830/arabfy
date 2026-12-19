// generate_images (spec §12.5, §12.6, BLD-18). For each picture asked for:
//   1. refuse what can never work, before any money moves (a prompt the
//      generator cannot read, a format the provider cannot make);
//   2. under the job's lock, check the per-job image count and the three cost
//      caps and write a PENDING ledger row (`reserve`): the row exists before the
//      provider is asked, so a crash cannot leave a spent picture unrecorded;
//   3. call the provider, with a deadline;
//   4. judge what came back by its bytes, not by what anyone says it is, and
//      settle the row at the cost the provider reported, or at zero when it
//      failed. A picture refused for its size or type was still paid for, so its
//      row books the real cost.
// One picture failing never takes its sisters with it: the answer is one result
// per picture. The provider's key never reaches here; neither does its error text.
import type { GenerateImageSpec, GenerateImagesRequest, GenerateImagesResponse, GeneratedImage } from '../../domain/tools.ts';
import type { CapHit, JobTokenClaims } from '../../domain/usage.ts';
import { sniffBinary } from '../pull/pull-theme.ts';
import type { ImageUsage } from '../usage/index.ts';
import type { UsageRef } from '../usage/index.ts';
import type { KeyedMutex } from './keyed-mutex.ts';
import { ImageProviderError, type ImageCounter, type ImageFormat, type ImageProvider, type ProviderImage, type ToolsConfig } from './ports.ts';

const ARABIC_SCRIPT = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/u;

const EXTENSION_FORMAT: Readonly<Record<string, ImageFormat>> = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp' };
const CONTENT_TYPE: Readonly<Record<ImageFormat, string>> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

export interface GenerateImagesDeps {
  readonly images: Pick<ImageUsage, 'reserve' | 'settle' | 'fail'>;
  readonly provider: ImageProvider;
  readonly counter: ImageCounter;
  readonly config: ToolsConfig;
  readonly mutex: KeyedMutex;
}

const failure = (out: string, detail: string): GeneratedImage => ({ out, ok: false, detail });

function extensionOf(out: string): string {
  const dot = out.lastIndexOf('.');
  return dot === -1 ? '' : out.slice(dot).toLowerCase();
}

function capDetail(cap: CapHit): string {
  if (cap === 'job') return 'This job has reached its cost limit, so no more pictures can be made. Use colours and gradients from the theme for the rest.';
  if (cap === 'account') return "The store's balance for this month is used up, so no more pictures can be made.";
  return 'Picture generation is paused for the moment. Use colours and gradients from the theme for the rest.';
}

function providerDetail(error: unknown): string {
  if (!(error instanceof ImageProviderError)) return 'The picture could not be generated.';
  if (error.kind === 'rate_limited') return 'The picture generator is busy (rate limit). Try again in a moment, or use a colour or gradient from the theme for now.';
  if (error.kind === 'unavailable') return 'The picture generator is unavailable right now.';
  if (error.kind === 'timeout') return 'The picture generator took too long.';
  return 'The picture could not be generated.';
}

/** What is wrong with a generated picture, judged by its bytes; undefined when it is fine. */
function judge(image: ProviderImage, wanted: ImageFormat, out: string, maxBytes: number): string | undefined {
  const size = image.bytes.byteLength;
  if (size > maxBytes) return `The generated picture is too large (${String(size)} bytes; the limit is ${String(maxBytes)}).`;
  const sniff = sniffBinary(image.bytes);
  if (sniff !== 'png' && sniff !== 'jpeg' && sniff !== 'webp') return 'The generator returned something that is not a PNG, JPEG or WebP picture.';
  if (sniff !== wanted) return `The generator returned a ${sniff.toUpperCase()} picture, but ${out} is a ${extensionOf(out)} file. Name the file with the ending that matches.`;
  return undefined;
}

interface Reserved {
  readonly spec: GenerateImageSpec;
  readonly format: ImageFormat;
  readonly entry: UsageRef;
}

export function createGenerateImages(deps: GenerateImagesDeps): (claims: JobTokenClaims, request: GenerateImagesRequest) => Promise<GenerateImagesResponse> {
  const { config } = deps;

  async function reserveAll(claims: JobTokenClaims, wanted: readonly { spec: GenerateImageSpec; format: ImageFormat }[], answers: Map<string, GeneratedImage>): Promise<Reserved[]> {
    const reserved: Reserved[] = [];
    // Count and reserve under one lock per job: two calls at once cannot both see room for the last picture.
    await deps.mutex.run(`images:${claims.jobId}`, async () => {
      let stopped: string | undefined;
      for (const { spec, format } of wanted) {
        if (stopped !== undefined) {
          answers.set(spec.out, failure(spec.out, stopped));
          continue;
        }
        const made = await deps.counter.countForJob(claims.storeId, claims.jobId);
        if (made >= config.maxImagesPerJob) {
          stopped = `This job has reached its limit of ${String(config.maxImagesPerJob)} images.`;
          answers.set(spec.out, failure(spec.out, stopped));
          continue;
        }
        const reservation = await deps.images.reserve(claims, config.imageEstimateMicroUsd);
        if (!reservation.ok) {
          stopped = capDetail(reservation.cap);
          answers.set(spec.out, failure(spec.out, stopped));
          continue;
        }
        reserved.push({ spec, format, entry: reservation.entry });
      }
    });
    return reserved;
  }

  async function make({ spec, format, entry }: Reserved): Promise<GeneratedImage> {
    let provided: ProviderImage;
    try {
      provided = await deps.provider.generate({ prompt: spec.prompt, shape: spec.shape, format }, AbortSignal.timeout(config.imageTimeoutMs));
    } catch (error) {
      // Free of charge: nothing was made. If even the ledger fails here, the 15-minute sweep settles the row by its estimate.
      await deps.images.fail(entry).catch(() => false);
      return failure(spec.out, providerDetail(error));
    }
    // The provider charged for what it made, whether or not it is usable.
    const cost = provided.costMicroUsd >= 0n ? provided.costMicroUsd : config.imageEstimateMicroUsd;
    try {
      await deps.images.settle(entry, cost, provided.providerId);
    } catch {
      return failure(spec.out, 'The picture could not be recorded; try again.');
    }
    const refusal = judge(provided, format, spec.out, config.maxImageBytes);
    if (refusal !== undefined) return failure(spec.out, refusal);
    return { out: spec.out, ok: true, contentType: CONTENT_TYPE[format], dataBase64: Buffer.from(provided.bytes).toString('base64') };
  }

  return async (claims, request) => {
    const answers = new Map<string, GeneratedImage>();
    const wanted: { spec: GenerateImageSpec; format: ImageFormat }[] = [];
    for (const spec of request.images) {
      const format = EXTENSION_FORMAT[extensionOf(spec.out)];
      if (ARABIC_SCRIPT.test(spec.prompt)) {
        answers.set(spec.out, failure(spec.out, 'The prompt must be in English: the generator does not read Arabic and would draw something else. Describe the picture in English and keep any Arabic in the alt text.'));
      } else if (format === undefined || !deps.provider.formats.includes(format)) {
        const can = deps.provider.formats.map((one) => (one === 'jpeg' ? '.jpg' : `.${one}`)).join(' or ');
        answers.set(spec.out, failure(spec.out, `${extensionOf(spec.out)} pictures cannot be generated; name the file with ${can}.`));
      } else {
        wanted.push({ spec, format });
      }
    }
    const reserved = await reserveAll(claims, wanted, answers);
    const made = await Promise.all(reserved.map(make));
    for (const [index, one] of made.entries()) {
      const spec = reserved[index]?.spec;
      if (spec !== undefined) answers.set(spec.out, one);
    }
    return { results: request.images.map((spec) => answers.get(spec.out) ?? failure(spec.out, 'The picture was not made.')) };
  };
}
