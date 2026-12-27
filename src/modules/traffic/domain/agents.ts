// What the browser's own name says (spec 18.11, TRF-2, TRF-3): a bot, which is not counted, and the class of device,
// which is all that is kept of it. A list kept by hand: add a pattern when a new bot shows up in the hits.

/** Crawlers, link previewers, monitors and automated browsers. A visitor that never runs the script is not counted either. */
export const BOT_PATTERNS: readonly RegExp[] = [
  /bot\b|bot[/;) ]/iu,
  /crawl|spider|slurp|scrape|archiver|fetcher/iu,
  /facebookexternalhit|facebookcatalog|whatsapp\/|telegrambot|discordbot|slackbot|twitterbot|linkedinbot|pinterest|skypeuripreview|embedly/iu,
  /headlesschrome|phantomjs|selenium|playwright|puppeteer|webdriver|lighthouse|pagespeed|gtmetrix/iu,
  /curl\/|wget\/|python-requests|python-urllib|go-http-client|okhttp|java\/|apache-httpclient|node-fetch|axios\/|postmanruntime|insomnia/iu,
  /pingdom|uptimerobot|statuscake|site24x7|newrelic|datadog|monitor/iu,
  /ahrefs|semrush|mj12|dotbot|petalbot|yandex(images|bot)|baiduspider|bingpreview|google-inspectiontool|googleother|applebot|amazonbot|gptbot|claudebot|bytespider|perplexity/iu,
];

export function isBot(userAgent: string): boolean {
  return userAgent.trim() === '' || BOT_PATTERNS.some((pattern) => pattern.test(userAgent));
}

export type Device = 'mobile' | 'tablet' | 'desktop';

export function deviceOf(userAgent: string): Device {
  if (/ipad|tablet|kindle|silk\/|playbook|android(?!.*mobi)/iu.test(userAgent)) return 'tablet';
  if (/mobi|iphone|ipod|android|windows phone|blackberry/iu.test(userAgent)) return 'mobile';
  return 'desktop';
}
