// The answers for what the page asks at load and Arabfy cannot give yet or never
// will (spec 13.2, 13.3). Each is the page's own «nothing here»: it reads the
// answer, finds no stacks, no examples, no balance, and draws nothing. Which
// empty hides which part was read from the page's code, one by one; the hidden
// test (UI-6) asks a real browser whether the part is gone.

/** The lanes nobel offers on its one engine, with its words (`LANE_CHOICES`). */
export const LANES = [
  {
    id: 'dsh-fast',
    label: 'سريع',
    description: 'واجهةٌ مميّزة بتصميمٍ احترافيّ حسب طلبك خلال دقائق، ثمّ تضيف العمق بطلباتك خطوةً خطوة.',
  },
  {
    id: 'dsh',
    label: 'مميّز',
    description: 'يبني مشروعك بعمقٍ كامل من أوّل طلب — أطول من السريع.',
  },
  {
    id: 'dsh-pro',
    label: 'المسار الاحترافي',
    description: 'يفهم طلبك أوّلًا ثمّ يخطّط ويبني خطوةً خطوة مع اختبار كلّ جزء ومراجعته قبل التسليم — أبطأ من السريع، وأتقن.',
  },
] as const;

/** Arabfy builds stores: the one kind the (hidden) type select offers. */
export const KINDS = [{ id: 'store', label: 'متجر إلكتروني', pages: 1 }] as const;

export const INTAKE_ANSWER = { lanes: LANES, kinds: KINDS, githubImport: false, literalCopy: false } as const;

/** No stack switch: the page hides it when fewer than two stacks are offered. */
export const STACKS_ANSWER = { stacks: [] } as const;
/** No examples: the store page and the front door's gallery say there are none. */
export const EXAMPLES_ANSWER = { examples: [] } as const;
/** No theme catalogue yet: the page draws no template section while `startable` is not true. */
export const SANONO_ANSWER = { sections: [], startable: false } as const;
/** No hosting plans, no top-ups, no domains, no phone app: those parts are not drawn. */
export const PLANS_ANSWER = { plans: [], hosting: [], topUps: [], domainsEnabled: false, mobileApp: false } as const;
/** No balance in the answer: the balance pill stays hidden. */
export const POINTS_ANSWER = {} as const;
/** No tiers: the tier section of the composer is not drawn. */
export const MODEL_TIERS_ANSWER = { tiers: [], defaults: {} } as const;
export const GITHUB_ANSWER = { enabled: false } as const;
export const INTEGRATIONS_ANSWER = { enabled: false, integrations: [] } as const;
export const WHATSAPP_ANSWER = { enabled: false } as const;
export const SERVICE_REQUESTS_MINE_ANSWER = { requests: [] } as const;
export const PROVIDERS_ANSWER = { google: false } as const;
