// What the live check of MyFatoorah (tools/gateways/smoke.ts) is allowed to touch. The tool may talk to MyFatoorah's documented
// TEST host and to no other: the guarded client it is given lists that one host, so even a settings mistake that points the app at a
// live address is refused at the door before anything is sent. The token comes only from the environment and is never printed.
import { createAppHttp, type AppHttp, type AppHttpDeps } from '../../src/kernel/providers/app-http.ts';
import { MYFATOORAH_TEST_HOST } from '../../src/apps/myfatoorah/myfatoorah.ts';

export const MYFATOORAH_TOKEN_VARIABLE = 'MYFATOORAH_TEST_TOKEN';

/** The only hosts the live check may call. */
export const MYFATOORAH_SMOKE_HOSTS: readonly string[] = [MYFATOORAH_TEST_HOST];

export function myfatoorahSmokeHttp(deps: AppHttpDeps): AppHttp {
  return createAppHttp(deps, 'myfatoorah', MYFATOORAH_SMOKE_HOSTS);
}

/** The settings and keys the check runs the app with: the test environment of the Kuwait region, the token from the environment. */
export function myfatoorahSmokeConfig(env: Readonly<Record<string, string | undefined>>): { readonly settings: Record<string, string>; readonly secrets: Record<string, string>; readonly currency: string } {
  const token = env[MYFATOORAH_TOKEN_VARIABLE];
  if (token === undefined || token === '') throw new Error(`missing ${MYFATOORAH_TOKEN_VARIABLE}: see the top of tools/gateways/smoke.ts`);
  return { settings: { environment: 'test', region: 'kw' }, secrets: { api_token: token, webhook_secret: 'smoke-webhook-secret-not-used' }, currency: 'KWD' };
}
