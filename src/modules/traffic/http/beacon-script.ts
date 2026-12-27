// The script every store page carries (spec 18.11, TRF-4, TRF-16): served by the platform from the store's own host,
// so the content security policy needs no `unsafe-inline`. It is static (cacheable); what differs between pages is in
// the tag's data attributes, which are part of the cached page. It reads nothing but the page's own address and the
// referrer's host, sends them once, and never holds up the page (`defer`, `sendBeacon`).
export const SCRIPT_PATH = '/_t/t.js';
export const HIT_PATH = '/_t/h';

export const BEACON_SCRIPT = `(function () {
  var tag = document.currentScript;
  if (!tag) return;
  var query = new URLSearchParams(location.search);
  var host = '';
  try {
    if (document.referrer) host = new URL(document.referrer).hostname;
  } catch (error) {}
  var body = JSON.stringify({
    p: tag.getAttribute('data-page'),
    i: tag.getAttribute('data-id') || '',
    r: host,
    s: query.get('utm_source') || '',
    m: query.get('utm_medium') || '',
    c: query.get('utm_campaign') || ''
  });
  if (!(navigator.sendBeacon && navigator.sendBeacon('${HIT_PATH}', body))) {
    fetch('${HIT_PATH}', { method: 'POST', body: body, keepalive: true }).catch(function () {});
  }
})();
`;

const TYPE = /^[a-z]+$/u;
const ID = /^[0-9a-f-]{36}$/u;

/** The tag put at the end of a store page's body. The values are checked, so nothing needs escaping. */
export function beaconTag(page: { readonly page: string; readonly id: string | undefined }): string {
  if (!TYPE.test(page.page)) return '';
  const id = page.id !== undefined && ID.test(page.id) ? ` data-id="${page.id}"` : '';
  return `<script src="${SCRIPT_PATH}" defer data-page="${page.page}"${id}></script>`;
}
