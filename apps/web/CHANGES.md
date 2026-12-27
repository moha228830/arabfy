# What differs from nobel's `web/`

The page is nobel's, copied at the commit in `UPSTREAM`. `test/web/copy.test.ts` fails on any change that is not listed here.
One bullet per file, then what changed in it. Everything else the page hides, it hides by itself on the empty answers of `src/modules/compat`.

- `index.html` — hides what has lost its meaning in Arabfy and that the page does not hide by itself on an empty answer (spec 13.2). Hiding edits only, none adding. Each hides with the page's own `.hidden` class (an attribute `hidden` loses to the page's `display:flex` rules):
  - the landing link «الأسعار» (`href="#ld-pricing"`) gets the `hidden` class: its section is already hidden, and the link would scroll to nothing;
  - the sidebar buttons `#nav-domains` and `#nav-hosting` get the `hidden` class: hosting is the platform's own and a custom domain is deferred;
  - the strip of price tabs above the home templates (`#home-tpl-tabs`) gets the `hidden` class: the ready themes are one category;
  - the phone's tab-bar button «موقعي» (`data-go="domains"`) gets the `hidden` class: it opens the domains screen; m6 gives it back as «متجري», opening the store panel;
  - the account menu drops «الباقات والأسعار», «إدارة الدومينات» and «إدارة الاستضافة» behind a new constant `HOSTING_VISIBLE = false`;
  - the account menu drops «إشعارات واتساب» behind a new constant `WHATSAPP_VISIBLE = false`.
- `index.html` — the editor and the home say what is true in Arabfy (spec 13.2), M9. Each change is small and meant to leave the look alone:
  - the home's balance pill: when `/api/points` carries `monthly` (the plan's credit for the month) it reads «what is left / the credit», its tooltip says the same, there is no «builds» sentence and the top-up «+» (`#balance-plus`) gets the `hidden` class; with `payments: false` the pill opens the statement, not the top-up dialog;
  - «نشر» is one confirmation (`PUBLISH_IN_ONE_STEP`, `openPublishConfirm`): the store's address and «انشر», one `POST /publish`; nobel's four steps stay in `publish-flow.js`, unreached;
  - `mountFrame` keeps the stage's own wait (ring and sentence) over the preview frame until the frame has loaded, so the frame's white box is never shown empty;
  - `stageWaitWords` takes a second argument: after a stop, with nothing built, the preview wait reads «أوقفتَ البناء» and stops turning, instead of «يُحمَّل مشروعك…» forever.
- `index.html` — the live stream is opened with a one-use ticket (spec 8, IDN-8), not with the session token in the address: `startStream` asks `POST /api/stream-ticket` first and opens `/events?ticket=`; `stopStream` and a newer `startStream` drop a ticket still on its way.
- `i18n/page-screens-2.js` — the English of the phone example («مثال: +966 50 000 0000»), and two new sentences of the balance pill (the plan's credit this month, and its being spent) with their English; every other sentence of the changes above already had one.
- `index.html` — M10, from the browser audit (nothing else about the look or the behaviour moves):
  - the phone example of «اطلب موقعك» (`#order-phone`, `#svc-phone`) and the sentence that refuses a bad number read «+966 50 000 0000» (a placeholder of zeros in the international form, not anyone's number), not a Qatari-looking 50909048: Arabfy is for every market, and the page and the server (`normalizePhone`) accept 7 to 15 digits with an optional «+»;
  - the «قريبًا» ribbon is gone from «إدارة المخازن» in the family section (landing and home): stock per variant, taken at each order and given back, is built (spec 9.2). Every other ribbon stays: the suite banner, «تاجر في سنونو؟» (spec 12.1), the point of sale, the Snoonu sync, accounting, loyalty, map reviews, WhatsApp offers and «تقارير لحظية» (the panel's home shows today's and the week's sales and the alerts, which is not what that card promises);
  - «الشروحات» stays and now opens a real page, `/guide`, which the server draws (`src/modules/compat/application/site-pages.ts`) with the parts the page's guide band links to; the band's «الوضع المتقدّم» link (two copies) gets the `hidden` class, because Arabfy has no advanced mode and so no such part;
  - going back to a version asks in the page's own sheet (`askRevert`: the version named, what going back does, «ارجع إلى هذه النسخة» and «ألغِ», which returns to the list) instead of the browser's `confirm()`; a refused rollback returns to the list. Nothing else of the version list changes. The other `confirm()` calls of the page (the bulk actions, disconnecting an account, the unsaved file, the plan step, the archived project) are on screens Arabfy does not show a merchant and stay as nobel has them.
- `i18n.js` — in English, the links to the guide (`/guide…`) carry `lang=en` the way the policy links already do, so the guide opens in the language of the page; their `#` part is kept.
- `i18n/page-screens-1.js` — the English of the three sentences of the rollback sheet and of the phone sentence's new example.
- `order-site.js` — the sentence that refuses a bad phone number carries the same neutral example as the page's.
- `index.html` — M16, the live preview of a running build (spec 11.8): in `noteBuild` the key given to `previewRefresh.version` is the last saved version's time as before, and while `/state` carries `preview.live` (a number that moves with every new snapshot) it carries that number too. A new snapshot, and the end of the build, are then a change of the key, so the frame reloads through the page's own throttle; nothing else of the page moves.

Not yet changed, and owed to m6 with the editor: the tab-bar button «متجري» (spec 13.2).

## Start form font samples (audit 23)

The start form drew its font samples from fonts.googleapis.com, which the page policy (font-src 'self') refuses. It now links `/_fonts/<family>.css`, the platform's own OFL fonts (themes/_fonts), served on the page's host.

## The publish sheet says what is true of a store the platform has not approved (audit, editor 15)

- `index.html` — `openPublishConfirm`: «موقعك يعمل» is said only when the store is active. `POST /api/projects/:id/publish` answers one more field besides `liveUrl`: `storeStatus` (`active`, `pending_review`, `suspended`, `closed`). For `pending_review` the sheet reads «نُشر موقعك وهو بانتظار مراجعة المنصّة» with the sentence that the site goes live at its address once the platform approves it; for any other status that is not active it reads «نُشر موقعك، لكنّ متجرك غير متاح للزوّار الآن». A reply without the field (nobel's own shape) keeps «موقعك يعمل».
- `i18n/page-screens-2.js` — the English of those three sentences.

## The selected category tab stays readable under the pointer (audit 4, templates 2)

- `sawiha-2026.css` — `.sanono-tab[aria-selected="true"]:hover:not(:disabled)` keeps the selected tab's own background and text. In nobel's page the general `button:hover:not(:disabled)` (a light grey background) is more specific than the selected tab's rule, so the white text of the selected tab of «كل القوالب» sat on light grey (contrast 1.1) while the pointer was on it. The look at rest is unchanged.

## A build that failed is said and offered again (audit round 7, R7-2)

- `index.html` — a project whose first build failed no longer spins on «يُحمَّل مشروعك…». `stageWaitWords` takes a third argument, the `failure` that `/state` now sends beside `built`: the stage shows a mark (not the ring), «تعذّر بناء موقعك», the reason and a «أعد المحاولة» button that sends the same request again through `send` (`retryRequest`); `setPublishStanding` takes `built` and disables «نشر», with the reason as its title, while nothing was built successfully.
- `i18n/page-screens-2.js` — the English of the four new sentences (the failed stage, the two pill labels the server now sends short, the publish button's reason).

## The start form opens on the theme's own colours and fonts (M16, design system section 5)

- `index.html` — `sanonoColours` takes the theme's `look` (from its card in `GET /api/sanono`): the first swatch is «ألوان التصميم», chosen to begin with, and `read()` answers `theme` while it stays chosen; the logo's colours are offered and no longer taken by themselves over a designed look. Each font row begins with «خط التصميم», drawn in the theme's own font, and sends `theme`. A theme whose card has no `look` gets the form nobel has. The server applies what the merchant changes and fits each colour to the theme's page so it stays readable (`src/modules/themes/domain/preset-look.ts`).
- `i18n/page-sanono.js` — the English of «ألوان التصميم» and «خط التصميم».
- `index.html` — the start form asks for what a store needs and folds the rest (owner, 2026-12-23): «بيانات متجرك» (name, country, WhatsApp) is open; the logo, colours and fonts, and the English name, hours and language, are two folded parts marked «اختياري». The dashboard e-mail and password are no longer asked (the server never read them: the signed-in account is the store's login), nor is the Snoonu link (Arabfy is for every merchant); the sentence after a start says that. While the start is on its way the form shows a ring and «نجهّز متجرك…» over itself and takes no second press; a refusal takes it away and scrolls to the reason.
- `sawiha-2026.css` — the folded parts of the start form (`.sanono-fold`) and its waiting layer (`.sanono-busy`).
- `i18n/page-sanono.js` — the English of the start form's new sentences.

## The sign-in asks for the second step when the account has it (M26, spec 18.13)

- `index.html` — two hidden fields, one on sign-in and one on recovery, shown when the server answers `detail: "mfa_required"`; the next press sends `mfaCode`. Both are emptied and hidden on every change of state.
- `i18n/page-screens-2.js` — the English of the field's placeholder.
- `i18n/server-3.js` — the English of the two sentences the server says about the second step.

