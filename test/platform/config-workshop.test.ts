// Where the build workshops run (spec §4.3, §5.4): Docker by default, E2B when the settings say so.
// E2B needs its key, both templates and the public address the sandboxes reach the platform at,
// all together, and the sandboxes' public door is a listener of its own that only an E2B
// deployment with the studio opens.
import { describe, expect, it } from 'vitest';
import { listenerPlans, loadConfig } from '../../src/config.ts';

const STUDIO = { OPENROUTER_API_KEY: 'k', OPENROUTER_MODEL: 'm', FAL_API_KEY: 'f' };
const E2B = {
  WORKSHOP_PROVIDER: 'e2b',
  E2B_API_KEY: 'e2b_secret_key',
  E2B_WORKSHOP_TEMPLATE: 'arabfy-workshop',
  E2B_EXTRACT_TEMPLATE: 'arabfy-extract',
  WORKSHOP_PUBLIC_BASE_URL: 'https://arabfy.example',
};

describe('WORKSHOP_PROVIDER', () => {
  it('is docker by default, and needs nothing else', () => {
    expect(loadConfig({}).workshop).toEqual({ provider: 'docker' });
    expect(loadConfig({ WORKSHOP_PROVIDER: 'docker' }).workshop).toEqual({ provider: 'docker' });
    expect(() => loadConfig({ WORKSHOP_PROVIDER: 'lxc' })).toThrow(/WORKSHOP_PROVIDER/u);
  });

  it('takes e2b with its key, templates and public address', () => {
    expect(loadConfig({ ...E2B, ...STUDIO }).workshop).toEqual({
      provider: 'e2b',
      apiKey: 'e2b_secret_key',
      workshopTemplate: 'arabfy-workshop',
      extractTemplate: 'arabfy-extract',
      publicBaseUrl: 'https://arabfy.example',
    });
  });

  it.each(['E2B_API_KEY', 'E2B_WORKSHOP_TEMPLATE', 'E2B_EXTRACT_TEMPLATE', 'WORKSHOP_PUBLIC_BASE_URL'])('refuses to start with e2b and no %s, in production and out of it', (missing) => {
    const env: Record<string, string> = { ...E2B, ...STUDIO, SOURCE_SALT: 'a-long-enough-secret-salt' };
    delete env[missing];
    expect(() => loadConfig(env)).toThrow(new RegExp(missing, 'u'));
    expect(() => loadConfig({ ...env, NODE_ENV: 'production' })).toThrow(new RegExp(missing, 'u'));
  });

  it('never names the key in an error', () => {
    const env = { ...E2B, ...STUDIO, WORKSHOP_PUBLIC_BASE_URL: 'not a url' };
    expect(() => loadConfig(env)).toThrow(/WORKSHOP_PUBLIC_BASE_URL/u);
    try {
      loadConfig(env);
    } catch (error) {
      expect(String(error)).not.toContain('e2b_secret_key');
    }
  });

  it('wants https for the public address in production, and a host that is not a store host', () => {
    const prod = { ...E2B, ...STUDIO, NODE_ENV: 'production', SOURCE_SALT: 'a-long-enough-secret-salt' };
    expect(() => loadConfig({ ...prod, WORKSHOP_PUBLIC_BASE_URL: 'http://arabfy.example' })).toThrow(/https/u);
    expect(() => loadConfig({ ...prod, PLATFORM_DOMAIN: 'arabfy.example', STORES_DOMAIN: 'stores.example', WORKSHOP_PUBLIC_BASE_URL: 'https://shop.stores.example' })).toThrow(/stores/u);
    expect(() => loadConfig({ ...prod, WORKSHOP_PUBLIC_BASE_URL: 'https://arabfy.example/x?y=1' })).toThrow(/path|query/u);
    expect(loadConfig({ ...prod, PLATFORM_DOMAIN: 'arabfy.example', STORES_DOMAIN: 'stores.example' }).workshop).toMatchObject({ provider: 'e2b' });
  });
});

const names = (env: Record<string, string>): string[] => listenerPlans(loadConfig(env)).map((plan) => plan.name);

describe('the gateway listener', () => {
  it('exists only for e2b with the studio, on the core address, never on the workshop address', () => {
    expect(names({ ...STUDIO })).not.toContain('workshop-gateway');
    expect(names({ ...E2B })).not.toContain('workshop-gateway');
    const plans = listenerPlans(loadConfig({ ...E2B, ...STUDIO, CORE_ADDRESS: '10.9.0.2', WORKSHOP_ADDRESS: '10.9.1.2', WORKSHOP_GATEWAY_PORT: '8092' }));
    expect(plans.find((plan) => plan.name === 'workshop-gateway')).toEqual({ name: 'workshop-gateway', role: 'core', host: '10.9.0.2', port: 8092 });
  });

  it('may not share a port with another listener', () => {
    expect(() => loadConfig({ ...E2B, ...STUDIO, WORKSHOP_GATEWAY_PORT: '8090' })).toThrow(/two listeners on port 8090/u);
  });
});
