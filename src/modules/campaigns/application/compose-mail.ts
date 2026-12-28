// The mail of one recipient: the version in their language, the links with the campaign's UTM, and the two headers that let
// a mail provider unsubscribe them with one click (spec 18.15, CNS-2).
import { mediaIdsOf, productIdsOf, utmUrl, versionFor, type Content, type Language } from '../domain/campaign.ts';
import { renderMail } from '../domain/render.ts';
import type { CampaignMail, CampaignStore, CampaignsTx } from './ports.ts';

export interface Addresses {
  storeOrigin(subdomain: string): string;
  /** The address of the unsubscribe link of a token. */
  unsubscribe(subdomain: string, token: string): string;
}

export async function mailFor(tx: CampaignsTx, input: { readonly store: CampaignStore; readonly campaignId: string; readonly content: Content; readonly language: Language; readonly token: string; readonly to: string; readonly addresses: Addresses }): Promise<CampaignMail> {
  const { language, version } = versionFor(input.content, input.language);
  const facts = await tx.mailFacts(mediaIdsOf(version), productIdsOf(version), language);
  const unsubscribeUrl = input.addresses.unsubscribe(input.store.subdomain, input.token);
  const rendered = renderMail(version, {
    shopName: language === 'en' && input.store.nameEn !== '' ? input.store.nameEn : input.store.nameAr,
    language,
    link: (path) => utmUrl(input.addresses.storeOrigin(input.store.subdomain), path, input.campaignId),
    images: facts.images,
    products: facts.products,
    unsubscribeUrl,
  });
  return { to: input.to, subject: rendered.subject, text: rendered.text, html: rendered.html, headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } };
}
