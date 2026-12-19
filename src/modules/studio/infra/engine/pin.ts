// The one version of the build engine (DeepSeek harness, `@deepseek-ai/dsh`)
// the platform runs, and where everything lives inside the workshop image.
//
// Moved from nobel src/engines/dsh/pin.ts at 540d4b99. Dropped: the E2B
// sandbox's install prefix (the package is baked into the image, docker/
// workshop/Dockerfile), the accounts sidecar and the credential guard.
//
// The package is bumped only on purpose: change DSH_VERSION, docker/workshop/
// package.json, its lock file and dsh-package.json together, then re-run
// test/studio/engine-contract.test.ts against the real image (BLD-9).

export const DSH_PACKAGE = '@deepseek-ai/dsh';
export const DSH_VERSION = '0.1.7-rc.2';

/** The web profile's own default; dsh writes it into its system prompt, so it stays fixed. */
export const DSH_PORT = 3080;

/** Where the image installs the package (docker/workshop/Dockerfile). */
export const DSH_BIN = '/opt/arabfy/engine/node_modules/.bin/dsh';
export const DSH_INSTALLED_MANIFEST = '/opt/arabfy/engine/node_modules/@deepseek-ai/dsh/package.json';

/** The tool client baked into the image (docker/workshop/arabfy-tools.mjs). */
export const TOOLS_SCRIPT = '/opt/arabfy/arabfy-tools.mjs';

/**
 * dsh binds 127.0.0.1 only and refuses any other host, so the image carries a
 * byte relay (docker/workshop/arabfy-forward.mjs) that listens here and passes to
 * DSH_PORT. This is the port the platform asks `Workshop.urlFor` about.
 */
export const DSH_PUBLIC_PORT = 3081;
export const FORWARD_SCRIPT = '/opt/arabfy/arabfy-forward.mjs';

/** Where dsh discovers skills, relative to the theme root (its working directory). */
export const DSH_SKILLS_DIR = '.agents/skills';

/**
 * The variable dsh reads the relay token from: the overlay's route row names it
 * (`apiKeyEnv`). It opens the relay and the tool door, nothing else.
 */
export const DSH_KEY_ENV = 'ARABFY_MODEL_TOKEN';

/** The tool client's settings, in its own environment (the overlay row passes them). */
export const TOOLS_URL_ENV = 'ARABFY_TOOLS_URL';
export const TOOLS_TOKEN_ENV = 'ARABFY_DOOR_TOKEN';

/** The overlay row's id, and the namespace the model sees: `mcp__arabfy__check_theme` and so on. */
export const MCP_ROW_ID = 'arabfy-tools';
export const MCP_SERVER_NAME = 'arabfy';

/** The route key the job's one model lives under in the overlay. */
export const DSH_ROUTE_PROVIDER = 'arabfy';

/**
 * Where the engine keeps its own state inside a workshop. A workshop's root is
 * read-only and its home is the one writable place (the provider's work
 * directory, E2B's user home), so every path derives from `$HOME`, read once per
 * run. All of it sits outside the theme root, so the theme never carries it.
 */
export interface EnginePaths {
  readonly home: string;
  /** The engine's own files: overlay, logs. */
  readonly stateDir: string;
  readonly log: string;
  readonly patch: string;
  readonly forwardLog: string;
  /** dsh's own state: sessions and profiles. */
  readonly dshHome: string;
  /**
   * The facts file: dsh's user-global instructions file. The web profile mounts
   * `@deepseek-ai/dsh-agent-instructions`, which loads `$DSH_HOME/AGENTS.md` as a
   * durable baseline message before the first step.
   */
  readonly factsFile: string;
}

export function enginePaths(home: string): EnginePaths {
  const stateDir = `${home}/.arabfy-engine`;
  return {
    home,
    stateDir,
    log: `${stateDir}/server.log`,
    patch: `${stateDir}/overlay.yml`,
    forwardLog: `${stateDir}/forward.log`,
    dshHome: `${home}/.dsh`,
    factsFile: `${home}/.dsh/AGENTS.md`,
  };
}
