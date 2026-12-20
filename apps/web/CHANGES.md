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
- `index.html` — the live stream is opened with a one-use ticket (spec 8, IDN-8), not with the session token in the address: `startStream` asks `POST /api/stream-ticket` first and opens `/events?ticket=`; `stopStream` and a newer `startStream` drop a ticket still on its way.

Not yet changed, and owed to m6 with the editor: the tab-bar button «متجري» (spec 13.2).
