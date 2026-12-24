// The binding rule (spec 12.3). A port the program opens on all addresses is
// reachable from every workshop, and a workshop runs code nobody reviewed. So
// only the relay and the tool door listen on the address the workshops can
// reach; every other server (the app, the storefront, the admin, the metrics)
// listens on the core address or on loopback. No listener is ever on a wildcard.
export type ListenerRole = 'core' | 'workshop';

export interface ListenerPlan {
  readonly name: string;
  readonly role: ListenerRole;
  readonly host: string;
  /** 0 asks the system for a free port (tests). */
  readonly port: number;
}

export interface BindingConfig {
  /** The program's address on the core network (Postgres side). */
  readonly coreAddress: string;
  /** The program's address on the workshop network: what workshops reach. */
  readonly workshopAddress: string;
}

const WILDCARDS: ReadonlySet<string> = new Set(['', '0', '0.0.0.0', '*', '::', '[::]']);

export function isWildcardAddress(host: string): boolean {
  const value = host.trim().toLowerCase();
  if (WILDCARDS.has(value)) return true;
  // Any spelling of the IPv6 unspecified address: only zeros and colons.
  return /^[0:]+$/u.test(value) && value.includes(':');
}

export function isLoopbackAddress(host: string): boolean {
  const value = host.trim().toLowerCase();
  return value === 'localhost' || value === '::1' || /^127\.\d+\.\d+\.\d+$/u.test(value);
}

/** Throws one Error listing every plan that breaks the rule. */
export function checkBindings(plans: readonly ListenerPlan[], config: BindingConfig): void {
  const problems: string[] = [];
  for (const plan of plans) {
    if (isWildcardAddress(plan.host)) {
      problems.push(`${plan.name}: listens on all addresses (wildcard ${JSON.stringify(plan.host)}); name one address`);
      continue;
    }
    if (plan.role === 'workshop') {
      if (plan.host !== config.workshopAddress) {
        problems.push(`${plan.name}: a workshop listener must bind the workshop address ${config.workshopAddress}, not ${plan.host}`);
      }
      continue;
    }
    if (plan.host !== config.coreAddress && !isLoopbackAddress(plan.host)) {
      problems.push(`${plan.name}: must bind the core address ${config.coreAddress} or loopback, not ${plan.host}`);
    }
    // Sharing loopback is harmless: no workshop reaches it. Sharing any other address would put the app in front of workshops.
    if (plan.host === config.workshopAddress && !isLoopbackAddress(plan.host)) {
      problems.push(`${plan.name}: the app must not listen on the workshop address ${plan.host}`);
    }
  }
  if (isWildcardAddress(config.coreAddress)) problems.push('core address is a wildcard (all addresses)');
  if (isWildcardAddress(config.workshopAddress)) problems.push('workshop address is a wildcard (all addresses)');
  if (problems.length > 0) throw new Error(`binding rule broken:\n- ${[...new Set(problems)].join('\n- ')}`);
}
