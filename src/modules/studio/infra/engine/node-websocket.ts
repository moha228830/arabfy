// Moved from nobel src/platform/nodeWebSocket.ts at 540d4b99.
//
// Node's global `WebSocket` accepts an init object (`protocols`, `headers`)
// that the DOM typings do not declare. One typed door to it, so no caller casts.

export interface NodeWebSocketInit {
  readonly protocols?: string | string[];
  readonly headers?: Readonly<Record<string, string>>;
}

/** Opens a socket with the global `WebSocket` as it is at the call, so a test can install its own. */
export function openNodeWebSocket(url: string, init: NodeWebSocketInit): WebSocket {
  // Reflect.construct takes the init object the DOM typings do not declare; the result is checked, not assumed.
  const socket: unknown = Reflect.construct(globalThis.WebSocket, [url, init]);
  if (!(socket instanceof globalThis.WebSocket)) throw new Error('WebSocket did not construct a WebSocket');
  return socket;
}
