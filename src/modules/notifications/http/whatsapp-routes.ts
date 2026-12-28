// What the merchant needs to set the WhatsApp app up (spec 18.16): the webhook address and verify token to paste into Meta, and
// the templates to create there. The token is shown to whoever runs marketing.
import { requireScope, type Actor } from '../../../kernel/actor.ts';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';

export interface WhatsappSetup {
  readonly installed: boolean;
  readonly webhookUrl: string | null;
  readonly verifyToken: string | null;
  readonly templates: readonly { readonly name: string; readonly params: readonly string[]; readonly buttons: readonly { readonly ar: string; readonly en: string }[]; readonly text: { readonly ar: string; readonly en: string } }[];
}

export function whatsappRoutes(deps: { readonly info: (actor: Actor) => Promise<WhatsappSetup> }): RoutePlugin {
  return (routes) => {
    routes.get('/v1/stores/:storeId/marketing/whatsapp', { kind: 'store', scope: 'read_marketing', storeParam: 'storeId' }, ({ actor }) =>
      deps.info(requireScope(actor, actor?.storeId ?? '', 'read_marketing')));
  };
}
