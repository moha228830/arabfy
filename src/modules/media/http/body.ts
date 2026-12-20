// The raw body of an upload (spec 17). Fastify reads only JSON and text unless
// told otherwise, and multipart needs a plugin that is not installed, so an
// upload is its bytes as the body with the name in a header (`X-Filename`, URL
// encoded). These parsers hand the body over whole, as a Buffer, up to the
// route's own limit. SVG types are parsed too: the use case refuses them by
// name (`media.svg_refused`) instead of the server answering a bare 415.
//
// Call once on the application server, before it is ready.
import type { FastifyInstance } from 'fastify';

const UPLOAD_TYPES = [
  'application/octet-stream',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/svg+xml',
  'font/woff2',
];

export function installMediaBody(app: FastifyInstance): void {
  app.addContentTypeParser(UPLOAD_TYPES, { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
  });
}
