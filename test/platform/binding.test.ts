// The binding rule (spec 12.3): every port the program opens on all addresses is
// reachable from every workshop, so only the relay and the tool door listen on
// workshop-reachable addresses, and every other server listens on the core
// address or loopback. Wildcard addresses are never allowed.
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, listenerPlans } from '../../src/config.ts';
import { checkBindings, isWildcardAddress, type BindingConfig, type ListenerPlan } from '../../src/kernel/http/binding.ts';
import { listenAll, type RunningListeners } from '../../src/kernel/http/listen.ts';

const CONFIG: BindingConfig = { coreAddress: '10.0.1.5', workshopAddress: '10.0.2.5' };
const app = (host: string): ListenerPlan => ({ name: 'app', role: 'core', host, port: 8080 });
const relay = (host: string): ListenerPlan => ({ name: 'relay', role: 'workshop', host, port: 8090 });

describe('checkBindings', () => {
  it('accepts the app on the core address or loopback, and the relay and tools on the workshop address', () => {
    expect(() => checkBindings([app('10.0.1.5'), relay('10.0.2.5'), { ...relay('10.0.2.5'), name: 'tools' }], CONFIG)).not.toThrow();
    expect(() => checkBindings([{ ...app('127.0.0.1') }], { ...CONFIG, coreAddress: '127.0.0.1' })).not.toThrow();
  });

  it.each(['0.0.0.0', '::', '0:0:0:0:0:0:0:0', '', '*', '0'])('refuses the wildcard address %j for any listener', (host) => {
    expect(isWildcardAddress(host)).toBe(true);
    expect(() => checkBindings([app(host)], { ...CONFIG, coreAddress: host })).toThrow(/wildcard|all addresses/u);
    expect(() => checkBindings([relay(host)], { ...CONFIG, workshopAddress: host })).toThrow(/wildcard|all addresses/u);
  });

  it('does not call a real address a wildcard', () => {
    for (const host of ['127.0.0.1', '::1', '10.0.1.5', 'localhost']) expect(isWildcardAddress(host)).toBe(false);
  });

  it('refuses the app on the workshop address', () => {
    expect(() => checkBindings([app('10.0.2.5')], CONFIG)).toThrow(/app/u);
  });

  it('refuses the app on an address that is neither the core address nor loopback', () => {
    expect(() => checkBindings([app('203.0.113.9')], CONFIG)).toThrow(/core address/u);
  });

  it('refuses the relay anywhere but the workshop address', () => {
    expect(() => checkBindings([relay('10.0.1.5')], CONFIG)).toThrow(/relay/u);
    expect(() => checkBindings([relay('127.0.0.1')], CONFIG)).toThrow(/workshop address/u);
  });

  it('says every problem at once', () => {
    expect(() => checkBindings([app('0.0.0.0'), relay('0.0.0.0')], CONFIG)).toThrow(/app[\s\S]*relay/u);
  });
});

describe('the configuration', () => {
  it('listens on loopback unless told otherwise, and no listener on a wildcard', () => {
    const config = loadConfig({});
    const plans = listenerPlans(config);
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      expect(isWildcardAddress(plan.host)).toBe(false);
      expect(plan.host).toBe('127.0.0.1');
    }
  });

  it('refuses a wildcard address for the app, from the environment', () => {
    expect(() => loadConfig({ CORE_ADDRESS: '0.0.0.0' })).toThrow(/wildcard|all addresses/u);
    expect(() => loadConfig({ WORKSHOP_ADDRESS: '::' })).toThrow(/wildcard|all addresses/u);
  });

  it('refuses a port that is not a port, and two listeners on one port', () => {
    expect(() => loadConfig({ APP_PORT: 'eighty' })).toThrow();
    expect(() => loadConfig({ APP_PORT: '70000' })).toThrow();
    expect(() => loadConfig({ APP_PORT: '9000', STOREFRONT_PORT: '9000' })).toThrow(/port/u);
  });

  it('takes the relay and the tool door only when the studio keys are given', () => {
    const without = listenerPlans(loadConfig({}));
    expect(without.map((p) => p.name)).toEqual(['app', 'storefront']);
    const withKeys = listenerPlans(
      loadConfig({ WORKSHOP_ADDRESS: '10.0.2.5', OPENROUTER_API_KEY: 'k', OPENROUTER_MODEL: 'm/m', FAL_API_KEY: 'k' }),
    );
    expect(withKeys.map((p) => `${p.name}:${p.role}`)).toEqual(['app:core', 'storefront:core', 'relay:workshop', 'tools:workshop']);
  });
});

describe('listening', () => {
  let running: RunningListeners | undefined;
  afterEach(async () => {
    await running?.close();
    running = undefined;
  });

  it('puts the app listener on the address it was given, not on 0.0.0.0', async () => {
    const instance = Fastify({ logger: false });
    instance.get('/ping', () => 'pong');
    running = await listenAll([{ plan: { name: 'app', role: 'core', host: '127.0.0.1', port: 0 }, app: instance }], {
      coreAddress: '127.0.0.1',
      workshopAddress: '127.0.0.1',
    });
    const [only] = running.addresses();
    expect(only?.address).toBe('127.0.0.1');
    expect(only?.address).not.toBe('0.0.0.0');
    expect(only?.address).not.toBe('::');
    const response = await fetch(`http://127.0.0.1:${String(only?.port)}/ping`);
    expect(await response.text()).toBe('pong');
  });

  it('opens nothing at all when one plan breaks the rule', async () => {
    const good = Fastify({ logger: false });
    const bad = Fastify({ logger: false });
    await expect(
      listenAll(
        [
          { plan: { name: 'app', role: 'core', host: '127.0.0.1', port: 0 }, app: good },
          { plan: { name: 'storefront', role: 'core', host: '0.0.0.0', port: 0 }, app: bad },
        ],
        { coreAddress: '127.0.0.1', workshopAddress: '127.0.0.1' },
      ),
    ).rejects.toThrow(/wildcard|all addresses/u);
    expect(good.server.listening).toBe(false);
    expect(bad.server.listening).toBe(false);
  });

  it('closes every listener on close', async () => {
    const one = Fastify({ logger: false });
    const two = Fastify({ logger: false });
    running = await listenAll(
      [
        { plan: { name: 'app', role: 'core', host: '127.0.0.1', port: 0 }, app: one },
        { plan: { name: 'storefront', role: 'core', host: '127.0.0.1', port: 0 }, app: two },
      ],
      { coreAddress: '127.0.0.1', workshopAddress: '127.0.0.1' },
    );
    await running.close();
    expect(one.server.listening).toBe(false);
    expect(two.server.listening).toBe(false);
  });
});
