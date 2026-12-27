// What two-step sign-in needs from storage (spec 18.13). The secret is sealed at rest by the infrastructure: a use case
// only ever holds it in memory, and no result carries it after enrolment.
/** One unspent code of a sheet: its row and the salted value to check a typed code against. */
export interface LiveRecoveryCode {
  readonly id: string;
  readonly codeHash: string;
}

export interface MfaRecord {
  readonly secret: string;
  /** Unset until a first code proved the app holds the secret. */
  readonly confirmedAt: Date | undefined;
}

export interface MfaTx {
  /** The account's record with its secret opened, the row locked; undefined when there is none. */
  get(accountId: string): Promise<MfaRecord | undefined>;
  /** Those of these accounts whose two-step sign-in is on. Opens no secret. */
  enabledAmong(accountIds: readonly string[]): Promise<readonly string[]>;
  /** Keeps a new secret for an account that has not confirmed one; false when one is confirmed already. */
  saveSecret(accountId: string, secret: string, now: Date): Promise<boolean>;
  confirm(accountId: string, now: Date): Promise<void>;
  /** Moves the accepted step forward; false when `step` is not newer than the last one (the code was used, or is older). */
  takeStep(accountId: string, step: number): Promise<boolean>;
  replaceRecoveryCodes(accountId: string, codes: readonly { readonly id: string; readonly codeHash: string }[], now: Date): Promise<void>;
  liveRecoveryCodes(accountId: string): Promise<readonly LiveRecoveryCode[]>;
  /** True exactly once per code. */
  spendRecoveryCode(accountId: string, codeId: string, now: Date): Promise<boolean>;
  /** Removes the secret and revokes the unused codes. */
  disable(accountId: string, now: Date): Promise<void>;
}
