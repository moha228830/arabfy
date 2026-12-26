import { randomUUID } from 'node:crypto';
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { AppsSteps, DocumentsSource, EinvoiceRepository, EinvoiceTx, TaxFacts, TaxInvoicers } from './ports.ts';

export interface EinvoiceDeps {
  readonly repository: EinvoiceRepository;
  readonly invoicers: TaxInvoicers;
  readonly documents: DocumentsSource;
  /** The apps framework's steps for this app, for one merchant. */
  readonly apps: (actor: Actor) => AppsSteps;
  readonly clock?: Clock;
  readonly newId?: () => string;
}

export interface Context {
  readonly repository: EinvoiceRepository;
  readonly invoicers: TaxInvoicers;
  readonly documents: DocumentsSource;
  readonly apps: (actor: Actor) => AppsSteps;
  readonly clock: Clock;
  readonly newId: () => string;
}

export function contextOf(deps: EinvoiceDeps): Context {
  return { repository: deps.repository, invoicers: deps.invoicers, documents: deps.documents, apps: deps.apps, clock: deps.clock ?? systemClock, newId: deps.newId ?? randomUUID };
}

/** Checks the scope in the actor's own store, then runs `fn` in that store's transaction. */
export function asActor<T>(ctx: Context, actor: Actor | undefined, scope: Scope, fn: (tx: EinvoiceTx, who: Actor) => Promise<T>): Promise<T> {
  const checked = requireScope(actor, actor?.storeId ?? '', scope);
  return ctx.repository.inStore(checked.storeId, (tx) => fn(tx, checked));
}

/** Only a store registered for tax in Saudi Arabia has a ZATCA unit. */
export function eligibleFacts(facts: TaxFacts | undefined): TaxFacts {
  if (facts === undefined || !facts.registered || facts.country !== 'SA' || facts.currency !== 'SAR') throw new AppError('unprocessable', 'einvoice.not_eligible');
  return facts;
}
