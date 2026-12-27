// The signed-in account's own two-step sign-in (spec 18.13).
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

export const MfaStatus = z.object({ enabled: z.boolean(), recoveryCodesLeft: z.number().int().nonnegative() });
export type MfaStatus = z.infer<typeof MfaStatus>;
export const MfaEnrolment = z.object({ secret: z.string(), otpauthUri: z.string(), qrSvg: z.string().nullable() });
export type MfaEnrolment = z.infer<typeof MfaEnrolment>;

export function createSecurityApi(http: Http) {
  return {
    security: {
      status: () => http.json('GET', '/v1/account/mfa', { schema: MfaStatus }),
      start: (password: string) => http.json('POST', '/v1/account/mfa/start', { body: { password }, schema: MfaEnrolment }),
      confirm: (code: string) => http.json('POST', '/v1/account/mfa/confirm', { body: { code }, schema: z.object({ recoveryCodes: z.array(z.string()) }) }),
      disable: (password: string, code: string) => http.empty('POST', '/v1/account/mfa/disable', { body: { password, code } }),
    },
  };
}
