/** The few lines in index.html itself. A test says what this has to be when they change. */
export const INLINE = 'sha256-10/wWBuL4+ZUueBErqgltNtm+929Lq1dr96voGUi+MY=';

/** What a page may load and who may show it. Should a script ever get in that is not ours, it has nowhere to come from and nowhere to send to. */
export function pageHeaders(url: URL): Record<string, string> {
  const safe = url.protocol === 'https:';
  const policy = {
    'default-src': "'self'",
    // The two counters load only after somebody has accepted them.
    // Cloudflare puts a check for robots of its own into pages on a domain it looks after, and signs it with the word it reads here.
    // The word is another one each time, so that nobody else can know it.
    'script-src': `'self' '${INLINE}' 'nonce-${crypto.randomUUID()}' https://www.googletagmanager.com https://static.cloudflareinsights.com`,
    'worker-src': "'self' blob:",
    'style-src': "'self' 'unsafe-inline'",
    'img-src': "'self' data: blob: https://tiles.openfreemap.org https://*.google-analytics.com https://www.googletagmanager.com",
    'font-src': "'self' data:",
    'media-src': "'self' data: blob:",
    // Older versions of Safari do not count a game's own connection as 'self'.
    'connect-src': `'self' data: blob: ${safe ? 'wss' : 'ws'}://${url.host} https://tiles.openfreemap.org https://api.github.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://cloudflareinsights.com`,
    'object-src': "'none'",
    'base-uri': "'none'",
    'form-action': "'self'",
    'frame-ancestors': "'none'",
  };
  return {
    'content-security-policy': Object.entries(policy).map(([what, from]) => `${what} ${from}`).join('; '),
    'permissions-policy': 'geolocation=(self), camera=(self), microphone=(self), payment=(), usb=(), serial=(), hid=(), midi=(), display-capture=()',
    ...(safe && { 'strict-transport-security': 'max-age=31536000' }),
  };
}
