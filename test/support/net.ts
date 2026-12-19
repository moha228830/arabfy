import type { Server } from 'node:http';

/** The port a listening server got, without assuming what `address()` returns. */
export function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the server is not listening on a port');
  return address.port;
}
