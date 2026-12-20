// What the compatibility module is given: the use cases it translates to, the
// clock, and how a store's address is written. It reaches the other modules
// through their public surface only (spec 5.2).
import type { Clock } from '../../../kernel/clock.ts';
import type { UrlConfig } from '../../../kernel/http/urls.ts';
import type { Identity } from '../../identity/index.ts';
import type { StoresService } from '../../stores/index.ts';
import type { CompatStudio } from './studio-port.ts';

export type CompatIdentity = Pick<
  Identity,
  | 'register'
  | 'login'
  | 'logout'
  | 'me'
  | 'recover'
  | 'regenerateRecoveryCodes'
  | 'emailConfirmationStatus'
  | 'requestEmailConfirmation'
  | 'confirmEmail'
  | 'issueStreamTicket'
  | 'redeemStreamTicket'
>;

export type CompatStores = Pick<
  StoresService,
  'actorIn' | 'createStore' | 'listMyStores' | 'renameStore' | 'updateProfile' | 'starStore' | 'changeSubdomain' | 'closeStore'
>;

export interface CompatDeps {
  readonly identity: CompatIdentity;
  readonly stores: CompatStores;
  readonly clock: Clock;
  readonly urls: UrlConfig;
  /** The currency of a store made from the page, which has no field for one. Default `SAR`. */
  readonly defaultCurrency?: string;
  /** The studio and the theme publisher. Without them the editor's routes answer that the studio is off (spec 12). */
  readonly studio?: CompatStudio;
}
