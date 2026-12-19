// The real engine's rig for tests: the real image in a real workshop (the
// provider's own), a local OpenAI-compatible server standing in for the relay,
// and a tool door. Everything the engine reaches from inside the workshop is on
// the workshop network, at this program's address there, exactly as in
// production; the model is the only thing faked.
import { randomBytes } from 'node:crypto';
import type { EngineDoors } from '../../src/modules/studio/domain/engine.ts';
import type { Workshop } from '../../src/modules/studio/domain/workshop.ts';
import { createDockerApi } from '../../src/modules/studio/infra/workshop/docker-api.ts';
import { createDockerWorkshopProvider, type DockerWorkshopProvider } from '../../src/modules/studio/infra/workshop/provider.ts';
import { MockModel, type ModelReply, type ModelScript } from './mock-model.ts';
import { ToolDoor } from './tool-door.ts';

export const WORKSHOP_IMAGE = process.env['ARABFY_WORKSHOP_IMAGE'] ?? 'arabfy-workshop:dev';
export const REAL_THEME_ROOT = '/work/theme';
export const REAL_MODEL_ID = 'test/contract-model';

/**
 * The model turns dsh asks for. dsh also asks the model, once, for a session
 * title (a request with no tools); that one is answered here and never counted
 * as a turn of the scenario.
 */
export function turns(...replies: readonly ModelReply[]): ModelScript {
  let next = 0;
  return (request) => {
    if (!Array.isArray(request.body['tools'])) return { kind: 'text', text: 'Theme build' };
    const reply = replies[Math.min(next, replies.length - 1)] ?? { kind: 'text', text: 'done' };
    next += 1;
    return reply;
  };
}

export class RealEngineRig {
  readonly model = new MockModel();
  readonly door = new ToolDoor();
  readonly token = `job-${randomBytes(12).toString('hex')}`;
  private readonly provider: DockerWorkshopProvider;
  private readonly made: Workshop[] = [];
  private address = '';

  private constructor(provider: DockerWorkshopProvider) {
    this.provider = provider;
  }

  static async start(): Promise<RealEngineRig> {
    const api = createDockerApi({ socketPath: '/var/run/docker.sock' });
    if (!(await api.imageExists(WORKSHOP_IMAGE))) {
      throw new Error(`the workshop image "${WORKSHOP_IMAGE}" is not on this machine: build it with \`docker build -t ${WORKSHOP_IMAGE} docker/workshop\``);
    }
    const owner = `test-engine-${randomBytes(4).toString('hex')}`;
    const rig = new RealEngineRig(createDockerWorkshopProvider({ image: WORKSHOP_IMAGE, owner }, api));
    await rig.model.start();
    await rig.door.start('0.0.0.0');
    return rig;
  }

  doors(): EngineDoors {
    return {
      relayUrl: `${this.model.urlFrom(this.address)}/v1`,
      toolsUrl: this.door.urlFrom(this.address),
      token: this.token,
      modelId: REAL_MODEL_ID,
    };
  }

  /** A fresh workshop with an empty theme root, as the caller would leave it. */
  async workshop(): Promise<Workshop> {
    const workshop = await this.provider.create({ jobId: 'job-contract', storeId: 'store-contract', env: {} });
    this.made.push(workshop);
    this.address = workshop.platformAddress;
    await workshop.exec(['mkdir', '-p', REAL_THEME_ROOT]);
    return workshop;
  }

  async stop(): Promise<void> {
    await Promise.all(this.made.splice(0).map((workshop) => workshop.kill().catch(() => undefined)));
    await this.provider.sweep();
    await this.model.stop();
    await this.door.stop();
  }
}
