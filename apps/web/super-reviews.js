// What the platform is holding for a person to decide (#221): delivery alerts, notices and confirmations that did not land,
// connection webhooks whose outcome is unknown, and publications whose result is unconfirmed. The three views are the customer
// page's own modules in their operator scope; the customer's scope never reaches an `/api/super/` path.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { createDeliveryReviews } from './super-delivery-reviews.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { createWebhookReviews } from './webhook-reviews.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { createPublicationReviews } from './publication-reviews.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, head, registerTab } from './super-kit.js';

const identity = () => 'super';
const deliveries = createDeliveryReviews({ api, identity });
const webhooks = createWebhookReviews({ api, identity, adminPath: '/api/super/webhook-reviews' });
const publications = createPublicationReviews({ api, identity, adminPath: '/api/super/publication-reviews' });

function render(sheet) {
  deliveries.reset();
  webhooks.reset();
  publications.reset();
  const main = document.createElement('main');
  main.className = 'infra-main';
  main.append(deliveries.render('alert'), deliveries.render('notice'), deliveries.render('confirmation'), webhooks.render('admin'), publications.render('admin'));
  sheet.replaceChildren(head('المراجعات', 'ما تُمسكه المنصّة بانتظار قرارٍ بشريّ. القراءة لا تُنفّذ شيئًا؛ وما لا يُحسم يبقى معلّقًا.'), main);
}

registerTab('reviews', 'المراجعات', render);
