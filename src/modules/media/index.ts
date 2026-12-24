// The media module's public surface (spec 5.2): uploads kept by what they are,
// the files' public addresses, and the pieces main.ts builds on. Postgres and
// the disk live in infra/ and are built in the composition root.
export { createMediaService } from './application/service.ts';
export type { MediaService, MediaDeps, MediaPage, OpenedMedia, UploadInput } from './application/service.ts';
export type { BlobStore, DerivativeStore, ImageProcessor, MediaRepository, S3Settings, StoredStream } from './application/ports.ts';
export { mediaUrl } from './application/url.ts';
export { isMediaType, mediaPath } from './domain/media.ts';
export type { MediaKind, MediaObject, MediaType } from './domain/media.ts';
export { validateUpload } from './domain/upload.ts';
export type { UploadClaim, UploadRefusal, UploadResult } from './domain/upload.ts';
