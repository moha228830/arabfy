// A small typed client for the Docker Engine API over its unix socket, with
// only the calls the local workshop provider needs. No package: node:http.
import { request } from 'node:http';
import { z } from 'zod';

export class DockerError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(`docker ${status}: ${message}`);
    this.name = 'DockerError';
    this.status = status;
  }
}

const inspectSchema = z.object({
  Id: z.string(),
  Name: z.string().optional(),
  State: z.object({ Running: z.boolean().optional(), Status: z.string().optional() }).optional(),
  Config: z.object({ User: z.string().nullish(), Labels: z.record(z.string(), z.string()).nullish() }),
  HostConfig: z.object({
    Memory: z.number().nullish(),
    MemorySwap: z.number().nullish(),
    NanoCpus: z.number().nullish(),
    PidsLimit: z.number().nullish(),
    CapDrop: z.array(z.string()).nullish(),
    CapAdd: z.array(z.string()).nullish(),
    SecurityOpt: z.array(z.string()).nullish(),
    Privileged: z.boolean().nullish(),
    Binds: z.array(z.string()).nullish(),
    PublishAllPorts: z.boolean().nullish(),
    PortBindings: z.record(z.string(), z.unknown()).nullish(),
    ReadonlyRootfs: z.boolean().nullish(),
    NetworkMode: z.string().nullish(),
    Tmpfs: z.record(z.string(), z.string()).nullish(),
    Mounts: z.array(z.object({ Type: z.string(), Target: z.string() })).nullish(),
  }),
  NetworkSettings: z.object({
    Networks: z.record(z.string(), z.object({ IPAddress: z.string(), Gateway: z.string().nullish() })),
  }),
});
export type ContainerInfo = z.infer<typeof inspectSchema>;

const networkSchema = z.object({
  Id: z.string(),
  Name: z.string(),
  Internal: z.boolean().nullish(),
  Created: z.string().nullish(),
  Labels: z.record(z.string(), z.string()).nullish(),
  IPAM: z.object({ Config: z.array(z.object({ Subnet: z.string() })).nullish() }).nullish(),
  Containers: z.record(z.string(), z.unknown()).nullish(),
});
export type NetworkInfo = z.infer<typeof networkSchema>;

const idSchema = z.object({ Id: z.string() });
const execInspectSchema = z.object({ ExitCode: z.number().nullish(), Running: z.boolean() });
const listSchema = z.array(z.object({ Id: z.string(), Created: z.number().optional(), Names: z.array(z.string()).optional() }));

export interface ContainerSpec {
  readonly name: string;
  readonly body: Record<string, unknown>;
}

export interface DockerResponse {
  readonly status: number;
  readonly body: AsyncIterable<Uint8Array>;
  /** Stops reading and closes the connection. */
  destroy(): void;
}

export interface DockerApi {
  inspect(id: string): Promise<ContainerInfo>;
  imageExists(name: string): Promise<boolean>;
  create(spec: ContainerSpec): Promise<string>;
  start(id: string): Promise<void>;
  /** Force-removes, volumes included. A container that is already gone is not an error. */
  remove(id: string): Promise<void>;
  killContainer(id: string): Promise<void>;
  list(labels: readonly string[]): Promise<readonly { id: string; name: string; created: number }[]>;
  createExec(id: string, spec: Record<string, unknown>): Promise<string>;
  /** Starts an exec and returns its multiplexed output stream. */
  startExec(execId: string): Promise<DockerResponse>;
  startExecDetached(execId: string): Promise<void>;
  inspectExec(execId: string): Promise<{ exitCode: number | undefined; running: boolean }>;
  createVolume(name: string, labels: Record<string, string>, driverOpts: Record<string, string>): Promise<void>;
  /** Removes a volume. One that is already gone is not an error. */
  removeVolume(name: string): Promise<void>;
  listVolumes(labels: readonly string[]): Promise<readonly string[]>;
  /** An internal bridge network: no way out. */
  createNetwork(name: string, labels: Record<string, string>, subnet?: string): Promise<void>;
  inspectNetwork(name: string): Promise<NetworkInfo>;
  listNetworks(labels: readonly string[]): Promise<readonly NetworkInfo[]>;
  connectNetwork(network: string, container: string): Promise<void>;
  /** Disconnects, by force. A container or network that is already gone or not connected is not an error. */
  disconnectNetwork(network: string, container: string): Promise<void>;
  /** Removes a network. One that is already gone is not an error. */
  removeNetwork(name: string): Promise<void>;
  putArchive(id: string, directory: string, tar: Uint8Array): Promise<void>;
  getArchive(id: string, path: string): Promise<DockerResponse>;
}

export interface DockerApiOptions {
  readonly socketPath: string;
}

const q = encodeURIComponent;

async function collect(response: DockerResponse): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of response.body) parts.push(Buffer.from(chunk));
  return Buffer.concat(parts).toString('utf8');
}

async function failure(response: DockerResponse): Promise<DockerError> {
  const text = await collect(response);
  let message = text;
  try {
    const parsed = z.object({ message: z.string() }).safeParse(JSON.parse(text));
    if (parsed.success) message = parsed.data.message;
  } catch {
    // not JSON: keep the raw text
  }
  return new DockerError(response.status, message);
}

export function createDockerApi(options: DockerApiOptions): DockerApi {
  function send(method: string, path: string, body?: Uint8Array | string, contentType?: string): Promise<DockerResponse> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string | number> = {};
      if (body !== undefined) {
        headers['Content-Length'] = typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
        headers['Content-Type'] = contentType ?? 'application/json';
      }
      const req = request({ socketPath: options.socketPath, method, path, headers }, (res) => {
        resolve({ status: res.statusCode ?? 0, body: res, destroy: () => { res.destroy(); } });
      });
      req.on('error', reject);
      req.end(body);
    });
  }

  /** A call whose answer is a JSON document (or empty). Status >= 400 throws. */
  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await send(method, path, body === undefined ? undefined : JSON.stringify(body));
    if (response.status >= 400) throw await failure(response);
    const text = await collect(response);
    return text === '' ? undefined : JSON.parse(text);
  }

  return {
    async inspect(id) {
      return inspectSchema.parse(await call('GET', `/containers/${q(id)}/json`));
    },
    async imageExists(name) {
      const response = await send('GET', `/images/${name.split('/').map(q).join('/')}/json`);
      if (response.status === 404) {
        await collect(response);
        return false;
      }
      if (response.status >= 400) throw await failure(response);
      await collect(response);
      return true;
    },
    async create(spec) {
      return idSchema.parse(await call('POST', `/containers/create?name=${q(spec.name)}`, spec.body)).Id;
    },
    async start(id) {
      await call('POST', `/containers/${q(id)}/start`);
    },
    async remove(id) {
      try {
        await call('DELETE', `/containers/${q(id)}?force=true&v=true`);
      } catch (error) {
        if (error instanceof DockerError && error.status === 404) return;
        // A removal already in progress answers 409; the container is going.
        if (error instanceof DockerError && error.status === 409 && /already in progress/u.test(error.message)) return;
        throw error;
      }
    },
    async killContainer(id) {
      try {
        await call('POST', `/containers/${q(id)}/kill?signal=KILL`);
      } catch (error) {
        if (error instanceof DockerError && (error.status === 404 || error.status === 409)) return;
        throw error;
      }
    },
    async list(labels) {
      const filters = encodeURIComponent(JSON.stringify({ label: labels }));
      const rows = listSchema.parse(await call('GET', `/containers/json?all=true&filters=${filters}`));
      return rows.map((row) => ({ id: row.Id, name: (row.Names?.[0] ?? '').replace(/^\//u, ''), created: (row.Created ?? 0) * 1000 }));
    },
    async createExec(id, spec) {
      return idSchema.parse(await call('POST', `/containers/${q(id)}/exec`, spec)).Id;
    },
    async startExec(execId) {
      const response = await send('POST', `/exec/${q(execId)}/start`, JSON.stringify({ Detach: false, Tty: false }));
      if (response.status >= 400) throw await failure(response);
      return response;
    },
    async startExecDetached(execId) {
      await call('POST', `/exec/${q(execId)}/start`, { Detach: true, Tty: false });
    },
    async inspectExec(execId) {
      const info = execInspectSchema.parse(await call('GET', `/exec/${q(execId)}/json`));
      return { exitCode: info.ExitCode ?? undefined, running: info.Running };
    },
    async createVolume(name, labels, driverOpts) {
      await call('POST', '/volumes/create', { Name: name, Driver: 'local', Labels: labels, DriverOpts: driverOpts });
    },
    async removeVolume(name) {
      try {
        await call('DELETE', `/volumes/${q(name)}?force=true`);
      } catch (error) {
        if (error instanceof DockerError && error.status === 404) return;
        throw error;
      }
    },
    async listVolumes(labels) {
      const filters = encodeURIComponent(JSON.stringify({ label: labels }));
      const parsed = z.object({ Volumes: z.array(z.object({ Name: z.string() })).nullish() }).parse(await call('GET', `/volumes?filters=${filters}`));
      return (parsed.Volumes ?? []).map((v) => v.Name);
    },
    async createNetwork(name, labels, subnet) {
      const ipam = subnet === undefined ? {} : { IPAM: { Driver: 'default', Config: [{ Subnet: subnet }] } };
      await call('POST', '/networks/create', { Name: name, Driver: 'bridge', Internal: true, Attachable: false, Labels: labels, ...ipam });
    },
    async inspectNetwork(name) {
      return networkSchema.parse(await call('GET', `/networks/${q(name)}`));
    },
    async listNetworks(labels) {
      const filters = encodeURIComponent(JSON.stringify({ label: labels }));
      return z.array(networkSchema).parse(await call('GET', `/networks?filters=${filters}`));
    },
    async connectNetwork(network, container) {
      await call('POST', `/networks/${q(network)}/connect`, { Container: container });
    },
    async disconnectNetwork(network, container) {
      try {
        await call('POST', `/networks/${q(network)}/disconnect`, { Container: container, Force: true });
      } catch (error) {
        if (error instanceof DockerError && (error.status === 404 || error.status === 403 || /not connected/u.test(error.message))) return;
        throw error;
      }
    },
    async removeNetwork(name) {
      try {
        await call('DELETE', `/networks/${q(name)}`);
      } catch (error) {
        if (error instanceof DockerError && error.status === 404) return;
        throw error;
      }
    },
    async putArchive(id, directory, tar) {
      const response = await send('PUT', `/containers/${q(id)}/archive?path=${q(directory)}`, tar, 'application/x-tar');
      if (response.status >= 400) throw await failure(response);
      await collect(response);
    },
    async getArchive(id, path) {
      const response = await send('GET', `/containers/${q(id)}/archive?path=${q(path)}`);
      if (response.status >= 400) throw await failure(response);
      return response;
    },
  };
}
