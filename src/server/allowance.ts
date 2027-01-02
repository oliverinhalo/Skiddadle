import { SITE_NAME } from '../shared/vars';
import { escapeHtml, sendEmail } from './email';
import type { Env } from './env';

/**
 * What the free plan has least of is time. A game that is on keeps its 128 MB awake, and the plan has 13,000 GB-seconds
 * of that a day, for all games together. Once it is used up, games fail until midnight UTC.
 */
export const FREE_AWAKE = Math.floor(13_000 / 0.128);
/** The admin hears of a day that comes this far. Accounts and lobbies take a little too, and are not counted. */
export const NEARLY = 0.7;

/** Adds to how long games ran today. A game goes on whatever becomes of this. */
export async function noteAwake(env: Env, seconds: number) {
  try {
    if (!await env.ACCOUNTS.getByName('global').played(seconds) || !env.ADMIN_EMAIL) return;
    const hours = Math.round(FREE_AWAKE / 3600);
    const text = `Games on ${SITE_NAME} ran for more than ${Math.floor(hours * NEARLY)} hours today. Cloudflare’s free plan carries about ${hours} hours a day, all games together. After that they stop until midnight UTC. With the paid plan they go on: see Workers & Pages > Plans in your Cloudflare account. If you have that already, there is nothing to do.`;
    await sendEmail(env, env.ADMIN_EMAIL, `A busy day on ${SITE_NAME}`, text, `<p>${escapeHtml(text)}</p>`);
  } catch (e) {
    console.error('How long a game ran was not counted', e);
  }
}
