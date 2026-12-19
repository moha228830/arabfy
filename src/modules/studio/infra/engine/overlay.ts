// The deployment overlay: the profile patch dsh is started with.
//
// Moved from nobel src/engines/dsh/launch.ts (`renderDshPatch`, `tierRoute`)
// and src/engines/dsh/imageTool.ts (`renderImageMcpRow`) at 540d4b99. Changed:
// the one route is the job's relay (`doors.relayUrl`, key from the job token,
// model `doors.modelId`); the search row is gone (the workshop has no way out);
// the MCP row mounts Arabfy's tool client.
//
// A Cordis patch row replaces its entry's whole config, which is what both rows
// here intend: the `llm-pi-ai` row ships empty in the base bundle, and
// `agent-default-model` carries only the provider and model. Strings are
// written JSON-quoted, which YAML reads as double-quoted scalars.
//
// The overlay is a file inside the workshop, so no secret is written to it: the
// route reads its key from the environment (`apiKeyEnv`), and the tool client's
// token is read at boot through a `!!js` expression from dsh's own environment.
import type { EngineDoors } from '../../domain/engine.ts';
import {
  DSH_KEY_ENV,
  DSH_ROUTE_PROVIDER,
  MCP_ROW_ID,
  MCP_SERVER_NAME,
  TOOLS_SCRIPT,
  TOOLS_TOKEN_ENV,
  TOOLS_URL_ENV,
} from './pin.ts';

/** What dsh must know of the one model to serve it, and nothing that names a provider. */
export interface DshRoute {
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly vision: boolean;
  /** Anthropic models cache only when the request carries markers, which dsh places itself when told to. */
  readonly cacheMarkers: boolean;
  /** The reasoning level, when the model takes one. */
  readonly reasoningEffort?: string;
}

/** The longest a tool call may take: a theme check or a batch of images under one call. */
const TOOL_CALL_TIMEOUT_MS = 180_000;

/** A string as a YAML double-quoted scalar. */
const q = (value: string): string => JSON.stringify(value);

export function renderDshPatch(options: { readonly doors: EngineDoors; readonly route: DshRoute }): string {
  const { doors, route } = options;
  return [
    '# Written by the platform on every launch: deployment only.',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    `      ${DSH_ROUTE_PROVIDER}:`,
    `        apiKeyEnv: ${DSH_KEY_ENV}`,
    '        api: "openai-completions"',
    `        baseURL: ${q(doors.relayUrl)}`,
    '        models:',
    `          - id: ${q(doors.modelId)}`,
    `            contextWindow: ${String(route.contextWindow)}`,
    `            maxTokens: ${String(route.maxTokens)}`,
    `            input: ${route.vision ? '["text", "image"]' : '["text"]'}`,
    '            compat:',
    '              supportsUsageInStreaming: true',
    '              supportsDeveloperRole: false',
    '              supportsStore: false',
    ...(route.cacheMarkers ? ['              cacheControlFormat: "anthropic"'] : []),
    '- id: agent-default-model',
    '  config:',
    `    provider: ${DSH_ROUTE_PROVIDER}`,
    `    model: ${q(doors.modelId)}`,
    ...(route.reasoningEffort === undefined ? [] : [`    reasoningEffort: ${q(route.reasoningEffort)}`]),
    ...renderToolRow(doors),
    '',
  ].join('\n');
}

/**
 * The tool client's row: an `insert` of one `mcp-client` entry, in the form
 * dsh's own examples ship. `cwd` is dsh's own, which the launch sets to the
 * theme root, and every file the tools read or write is resolved against it.
 */
function renderToolRow(doors: EngineDoors): string[] {
  return [
    '# The tool client (the three tools of spec 12.5).',
    '- insert:',
    `    - id: ${MCP_ROW_ID}`,
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    `        serverName: ${MCP_SERVER_NAME}`,
    '        transport: stdio',
    '        command: !!js process.execPath',
    `        args: [${q(TOOLS_SCRIPT)}]`,
    '        cwd: !!js process.cwd()',
    '        env:',
    `          ${TOOLS_URL_ENV}: ${q(doors.toolsUrl)}`,
    `          ${TOOLS_TOKEN_ENV}: !!js process.env.${TOOLS_TOKEN_ENV}`,
    `        toolCallTimeoutMs: ${String(TOOL_CALL_TIMEOUT_MS)}`,
  ];
}
