import { SITE_NAME } from '../shared/vars';
import type { Env } from './env';
import { PATIENCE, json, randomHex, sha256 } from './http';

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const sixDigitCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
/** How long a code is good for. */
export const CODE_FOR = 10 * 60_000;

export async function sendEmail(env: Env, to: string, subject: string, text: string, html: string): Promise<boolean> {
  if (!env.RESEND_API_KEY) return false;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.EMAIL_FROM ?? `${SITE_NAME} <onboarding@resend.dev>`, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(PATIENCE),
    });
    // The person is told to try again. Why it happened, such as a used up daily number of emails, is for whoever runs the site.
    if (!response.ok) console.error('Resend refused an email', response.status, (await response.text()).slice(0, 300));
    return response.ok;
  } catch (e) {
    console.error('Resend did not answer', e);
    return false;
  }
}

type Purpose = 'verify' | 'reset' | 'second';

export async function sendCode(env: Env, email: string, code: string, purpose: Purpose = 'verify'): Promise<boolean> {
  if (purpose === 'second') {
    const why = 'It is for setting up the authenticator app that opens the admin panel, and it expires in 10 minutes. If that was not you, somebody knows your password: change it now.';
    return sendEmail(env, email, `Set up ${SITE_NAME} admin`, `Your ${SITE_NAME} admin code is ${code}. ${why}`, `<p>Your ${SITE_NAME} admin code is <strong>${code}</strong>.</p><p>${why}</p>`);
  }
  const reset = purpose === 'reset';
  const subject = reset ? `Reset your ${SITE_NAME} password` : `Verify your ${SITE_NAME} email`;
  const text = reset
    ? `Your ${SITE_NAME} password reset code is ${code}. It expires in 10 minutes. If you did not ask for a password reset, you can ignore this email.`
    : `Your ${SITE_NAME} email verification code is ${code}. It expires in 10 minutes. You only need to verify your email once.`;
  const html = reset
    ? `<p>Your ${SITE_NAME} password reset code is <strong>${code}</strong>.</p><p>It expires in 10 minutes. If you did not ask for a password reset, you can ignore this email.</p>`
    : `<p>Your ${SITE_NAME} email verification code is <strong>${code}</strong>.</p><p>It expires in 10 minutes. You only need to verify your email once.</p>`;
  return sendEmail(env, email, subject, text, html);
}

const NO_MAIL = 'The email did not go out. Try again in a few minutes.';
export async function mailCode(env: Env, email: string, save: (challenge: string, codeHash: string) => Promise<unknown>, purpose: Purpose = 'verify'): Promise<Response> {
  const code = sixDigitCode();
  const challenge = randomHex(16);
  await save(challenge, await sha256(`${challenge}:${code}`));
  if (!(await sendCode(env, email, code, purpose))) return json({ error: NO_MAIL }, 502);
  return json({ challenge, message: 'Check your email for a six-digit verification code.' });
}

export async function sendWeeklyReport(env: Env) {
  if (!env.ADMIN_EMAIL || !env.RESEND_API_KEY) return;
  const report = await env.ACCOUNTS.getByName('global').weeklyReport(Date.now() - 7 * 24 * 60 * 60_000);
  const lifetime = report.lifetime.length
    ? report.lifetime.map((p) => `${p.email} (£${(p.amount / 100).toFixed(2)})`).join('\n')
    : 'None';
  const text = [
    `${SITE_NAME} weekly report`,
    `Signups: ${report.signups}`,
    `Games played: ${report.games}`,
    `Amount earned: £${(report.earned / 100).toFixed(2)}`,
    `Messages to read in the admin panel: ${report.told}`,
    `Different errors this week: ${report.broke}`,
    '', 'Paid lifetime passes:', lifetime,
  ].join('\n');
  const html = `<h1>${SITE_NAME} weekly report</h1><ul><li>Signups: ${report.signups}</li><li>Games played: ${report.games}</li><li>Amount earned: £${(report.earned / 100).toFixed(2)}</li><li>Messages to read in the admin panel: ${report.told}</li><li>Different errors this week: ${report.broke}</li></ul><h2>Paid lifetime passes</h2><pre>${escapeHtml(lifetime)}</pre>`;
  await sendEmail(env, env.ADMIN_EMAIL, `${SITE_NAME} weekly report`, text, html);
}
