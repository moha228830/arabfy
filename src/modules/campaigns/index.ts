// The campaigns module's public surface (spec 5.2, 18.15). Postgres lives in infra/ and is built in the composition root.
export { createCampaignsService } from './application/service.ts';
export type { CampaignInput, CampaignsDeps, CampaignsService } from './application/service.ts';
export { createCampaignSender, newToken } from './application/sender.ts';
export type { CampaignSender, SenderDeps } from './application/sender.ts';
export type { Campaign, CampaignMail, CampaignMailer, CampaignResults, CampaignStore, CampaignsRepository } from './application/ports.ts';
export { DAILY_LIMIT, RATE_PER_MINUTE } from './domain/campaign.ts';
export type { CampaignStatus, Content } from './domain/campaign.ts';
