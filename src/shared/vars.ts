/** Names, addresses and prices. Whoever runs their own site changes them here. */
export const SITE_NAME = 'Skidaddle';
/** The code of this website and its apps, for anyone who wants it. */
export const REPO_URL = 'https://github.com/oliverinhalo/Skidaddle';
/** The same website with the same games, whichever of these it is opened at. */
export const ADDRESSES = ['skidaddle.jacoblevy.co.uk', 'skiddadle.jacoblevy.co.uk', 'skiddadle.jacobelilevy.workers.dev'];
export const ACCOUNT_TITLE = 'Accounts & scores';
/** How much somebody can write under "Tell us". */
export const TELL_LENGTH = 1000;

export const LEGAL_LINKS = {
  terms: { href: '/terms', label: 'Terms of Service', consentLabel: 'Terms of Service' },
  privacy: { href: '/privacy', label: 'Privacy Policy', consentLabel: 'Privacy Policy' },
  refunds: { href: '/refunds', label: 'Refund & Virtual Goods Policy', consentLabel: 'digital refund waiver' },
} as const;

export const LEGAL_MENU = [LEGAL_LINKS.terms, LEGAL_LINKS.privacy, LEGAL_LINKS.refunds] as const;

export const LEGAL_CONSENT_ERROR =
  `Please agree to the ${LEGAL_LINKS.terms.consentLabel}, ${LEGAL_LINKS.privacy.consentLabel}, and ${LEGAL_LINKS.refunds.consentLabel} before buying.`;

/** What passes cost, in pence, until that is changed in the admin panel. The description is what SumUp shows. */
export const HOST_PASSES = {
  game: { amount: 100, description: `${SITE_NAME} single-game hosting pass` },
  lifetime: { amount: 1000, description: `${SITE_NAME} lifetime hosting pass` },
} as const;

export type HostPass = keyof typeof HOST_PASSES;

export const formatPrice = (pence: number) => {
  const pounds = pence / 100;
  return `£${Number.isInteger(pounds) ? pounds : pounds.toFixed(2)}`;
};

/** Analytics stay off while these are empty. */
export const ANALYTICS = {
  googleMeasurementId: '',
  cloudflareToken: '',
} as const;
