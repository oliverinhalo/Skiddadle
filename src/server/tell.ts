import { SITE_NAME, TELL_LENGTH } from '../shared/vars';
import { escapeHtml, sendEmail } from './email';
import type { Env } from './env';
import { WAIT, bodyOf, json, tooMany } from './http';
import { emailPattern } from './session';

/** What to look at when something is wrong on one kind of phone only: "Android 16, Chrome 143". */
export function phoneOf(agent: string): string {
  const system = /iPhone OS (\d+)/.exec(agent) ?? /CPU OS (\d+)/.exec(agent) ?? /Android (\d+)/.exec(agent);
  const on = system ? `${/Android/.test(agent) ? 'Android' : /iPad/.test(agent) ? 'iPad' : 'iPhone'} ${system[1]}`
    : /Windows|Macintosh|CrOS|Linux/.exec(agent)?.[0].replace('Macintosh', 'Mac').replace('CrOS', 'Chromebook') ?? 'Something else';
  // In this order, as most of them also say that they are Chrome or Safari.
  for (const [name, mark] of [['Firefox', /(?:Firefox|FxiOS)\/(\d+)/], ['Edge', /Edg\w*\/(\d+)/], ['Samsung Internet', /SamsungBrowser\/(\d+)/], ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+).*Safari/]] as const) {
    const found = mark.exec(agent);
    if (found) return `${on}, ${name} ${found[1]}`;
  }
  return on;
}

const versionOf = (said: unknown) => (typeof said === 'string' && /^\d{1,4}(\.\d{1,5}){1,3}$/.test(said) ? `v${said}` : '');
const withApp = (request: Request, app: unknown) => `${phoneOf(request.headers.get('user-agent') ?? '')}${app === true ? ', the app' : ''}`;

/** The app broke on somebody's phone. It says so by itself, without who, where or in which game. */
export async function broke(request: Request, env: Env): Promise<Response> {
  if (await tooMany(request, env.AUTH, 'broke')) return json({ error: WAIT }, 429);
  const body = await bodyOf(request) as { what?: unknown; version?: unknown; app?: unknown } | null;
  if (typeof body?.what !== 'string' || !body.what.trim() || body.what.length > 800) return json({ error: 'Not found.' }, 404);
  await env.ACCOUNTS.getByName('global').broke(body.what.trim(), versionOf(body.version), withApp(request, body.app));
  return json({ ok: true }, 201);
}

/** Something a player wants whoever runs the site to know. Nobody needs an account for it. */
export async function tell(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (await tooMany(request, env.AUTH, 'tell')) return json({ error: WAIT }, 429);
  const body = await bodyOf(request) as { text?: unknown; reply?: unknown; version?: unknown; app?: unknown } | null;
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  const reply = typeof body?.reply === 'string' ? body.reply.trim().toLowerCase() : '';
  if (!text) return json({ error: 'Write a few words first.' }, 400);
  if (text.length > TELL_LENGTH) return json({ error: `Keep it to ${TELL_LENGTH} characters.` }, 400);
  if (reply && (!emailPattern.test(reply) || reply.length > 254)) return json({ error: 'That email address does not look right.' }, 400);
  const version = versionOf(body?.version);
  const about = `${version && `${version}, `}${withApp(request, body?.app)}`;
  const kept = await env.ACCOUNTS.getByName('global').tell(text, reply, about);
  if (!kept) return json({ error: 'There is no room for more messages right now. Try again tomorrow.' }, 503);
  if (kept.first && env.ADMIN_EMAIL) ctx.waitUntil(sendTold(env, env.ADMIN_EMAIL, text, reply, about));
  return json({ ok: true }, 201);
}

function sendTold(env: Env, to: string, text: string, reply: string, about: string) {
  const answer = reply ? `Answer to: ${reply}` : 'They left no address for an answer.';
  const rest = 'You get one of these emails a day at most. Everything people write is in the admin panel.';
  return sendEmail(env, to, `Somebody wrote to you on ${SITE_NAME}`, [text, '', about, answer, '', rest].join('\n'),
    `<p style="white-space:pre-wrap">${escapeHtml(text)}</p><p>${escapeHtml(about)}<br>${escapeHtml(answer)}</p><p>${rest}</p>`);
}
