import { HOST_PASSES, SITE_NAME } from '../shared/vars';
import type { OpenPayment } from './accounts';
import { escapeHtml, sendEmail } from './email';
import { type Env, freeHosting } from './env';
import { PATIENCE, WAIT, bodyOf, json, randomHex, wornOut } from './http';
import { currentAccount } from './session';

/** Until whoever runs the site has set this up, passes can only be given away. */
const selling = (env: Env) => !!(env.SUMUP_API_KEY && env.SUMUP_MERCHANT_CODE);

async function verifySumupCheckout(
  payment: Pick<OpenPayment, 'id' | 'amount' | 'currency'>,
  checkoutId: string,
  env: Env,
): Promise<'paid' | 'pending' | 'failed' | 'invalid' | null> {
  let checked: Response;
  try {
    checked = await fetch(`https://api.sumup.com/v0.1/checkouts/${encodeURIComponent(checkoutId)}`, {
      headers: { authorization: `Bearer ${env.SUMUP_API_KEY}` },
      signal: AbortSignal.timeout(PATIENCE),
    });
  } catch {
    return null;
  }
  if (!checked.ok) return null;
  let checkout: {
    checkout_reference?: string; status?: string; amount?: number; currency?: string; merchant_code?: string;
  };
  try {
    checkout = await checked.json() as typeof checkout;
  } catch {
    return null;
  }
  if (checkout.checkout_reference !== payment.id || checkout.merchant_code !== env.SUMUP_MERCHANT_CODE
    || Math.round(Number(checkout.amount) * 100) !== payment.amount || checkout.currency !== payment.currency) return 'invalid';
  if (checkout.status === 'PAID') {
    const granted = await env.ACCOUNTS.getByName('global').completePayment(checkoutId, payment.amount, payment.currency);
    return granted ? 'paid' : 'invalid';
  }
  return checkout.status === 'PENDING' ? 'pending' : 'failed';
}

export async function sumupNotify(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  if (!selling(env)) return json({ error: 'Payments are not configured.' }, 503);
  const event = await bodyOf(request) as { event_type?: unknown; id?: unknown } | null;
  if (event?.event_type !== 'CHECKOUT_STATUS_CHANGED' || typeof event.id !== 'string' || event.id.length > 100) {
    return json({ error: 'Invalid notification.' }, 400);
  }

  const accounts = env.ACCOUNTS.getByName('global');
  const payment = await accounts.paymentForReference(event.id);
  if (!payment) return json({ ok: true });
  const verified = await verifySumupCheckout(payment, event.id, env);
  if (verified === null) return json({ error: 'Could not confirm payment with SumUp.' }, 503);
  if (verified === 'invalid') return json({ error: 'Payment details did not match.' }, 400);
  if (verified === 'paid') await notifyPaid(env, accounts, event.id);
  return json({ ok: true });
}

async function notifyPaid(
  env: Env,
  accounts: {
    paymentForReference: (reference: string) => Promise<{ id: string } | null>;
    claimPaymentNotification: (id: string) => Promise<{ email: string; kind: string; amount: number } | null>;
    releasePaymentNotification: (id: string) => Promise<void>;
  },
  providerReference: string,
) {
  if (!env.ADMIN_EMAIL) return;
  const payment = await accounts.paymentForReference(providerReference);
  if (!payment) return;
  const claimed = await accounts.claimPaymentNotification(payment.id);
  if (!claimed) return;
  const kind = claimed.kind === 'lifetime' ? 'Lifetime hosting pass' : 'Single-game hosting pass';
  const amount = `£${(claimed.amount / 100).toFixed(2)}`;
  const payer = claimed.email || 'somebody who has deleted their account';
  const sent = await sendEmail(
    env,
    env.ADMIN_EMAIL,
    `${SITE_NAME}: payment received (${amount})`,
    `A ${kind.toLowerCase()} was paid for by ${payer}. Amount: ${amount}. Payment ID: ${payment.id}.`,
    `<p>A <strong>${kind.toLowerCase()}</strong> was paid for by <strong>${escapeHtml(payer)}</strong>.</p><p>Amount: <strong>${amount}</strong><br>Payment ID: <code>${payment.id}</code></p>`,
  );
  if (!sent) await accounts.releasePaymentNotification(payment.id);
}

/** Finds out how an open payment ended, and hands over the pass if it was paid. */
export async function settle(payment: OpenPayment, env: Env) {
  const accounts = env.ACCOUNTS.getByName('global');
  const how = await verifySumupCheckout(payment, payment.providerRef!, env);
  if (how === 'paid') await notifyPaid(env, accounts, payment.providerRef!);
  if (how === 'failed' || how === 'invalid') await accounts.closePayment(payment.id);
  return how;
}

/** Buying a pass to host games. */
export async function paymentsApi(request: Request, env: Env, path: string): Promise<Response | null> {
  const accounts = env.ACCOUNTS.getByName('global');
  if (path === '/api/payments/prices' && request.method === 'GET') {
    return json({ ...await accounts.getPrices(), hosting: freeHosting(env) ? 'free' : selling(env) ? 'sold' : 'closed' });
  }
  if (path === '/api/payments/checkout' && request.method === 'POST') {
    const account = await currentAccount(request, env);
    if (!account) return json({ error: 'Sign in to buy a hosting pass.' }, 401);
    if (!selling(env)) return json({ error: 'Payments are not configured yet.' }, 503);
    const body = await bodyOf(request) as { pass?: unknown } | null;
    if (body?.pass !== 'game' && body?.pass !== 'lifetime') return json({ error: 'Choose a valid hosting pass.' }, 400);
    const prices = await accounts.getPrices();
    const kind = body.pass;
    const pass = { ...HOST_PASSES[kind], amount: prices[kind] };
    if (await wornOut(env, `pay:${account.id}`)) return json({ error: WAIT }, 429);
    if (await accounts.hasLifetimePass(account.id, account.email)) return json({ error: 'You already have a lifetime pass.' }, 409);
    const begin = () => accounts.beginPayment(randomHex(16), account.id, account.email, kind, pass.amount);
    let { fresh, payment } = await begin();
    if (!fresh) {
      // Tapped twice, or back from the payment page. One page for both, so that nobody can pay twice.
      if (!payment.url) return json({ error: 'The payment page is already opening. Give it a few seconds.' }, 409);
      const how = await settle(payment, env);
      if (how === 'paid') return json({ paid: true });
      if (how !== 'failed' && how !== 'invalid') return json({ url: payment.url });
      ({ fresh, payment } = await begin());
      if (!fresh) return json({ error: 'The payment page is already opening. Give it a few seconds.' }, 409);
    }
    const { id } = payment;
    const origin = new URL(request.url).origin;
    let checkout: { id?: string; hosted_checkout_url?: string } | null = null;
    try {
      const response = await fetch('https://api.sumup.com/v0.1/checkouts', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.SUMUP_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          checkout_reference: id,
          amount: pass.amount / 100,
          currency: 'GBP',
          merchant_code: env.SUMUP_MERCHANT_CODE,
          description: pass.description,
          valid_until: new Date(Date.now() + 30 * 60_000).toISOString(),
          redirect_url: `${origin}/?payment=complete&reference=${encodeURIComponent(id)}`,
          return_url: `${origin}/api/payments/sumup-notify`,
          hosted_checkout: { enabled: true },
        }),
        signal: AbortSignal.timeout(PATIENCE),
      });
      if (response.ok) checkout = await response.json();
      else console.error('SumUp refused a checkout', response.status, (await response.text()).slice(0, 300));
    } catch (e) {
      console.error('SumUp did not answer', e);
    }
    if (!checkout?.id || !checkout.hosted_checkout_url?.startsWith('https://checkout.sumup.com/')) {
      await accounts.closePayment(id);
      return json({ error: 'The payment page did not open, and nothing was paid. Try again in a few minutes.' }, 502);
    }
    await accounts.setPaymentReference(id, checkout.id, checkout.hosted_checkout_url);
    return json({ url: checkout.hosted_checkout_url });
  }
  if (path === '/api/payments/status' && request.method === 'GET') {
    const account = await currentAccount(request, env);
    if (!account) return json({ error: 'Sign in to check your pass.' }, 401);
    if (!selling(env)) return json({ error: 'Payments are not configured yet.' }, 503);
    const reference = new URL(request.url).searchParams.get('reference') ?? '';
    if (!/^[a-f0-9]{32}$/.test(reference)) return json({ error: 'Invalid payment reference.' }, 400);
    const payment = await accounts.paymentById(reference, account.id);
    if (!payment) return json({ error: 'Payment not found.' }, 404);
    if (payment.status === 'paid') return json({ status: 'paid' });
    if (!payment.providerRef) return json({ status: 'pending' });
    const verified = await verifySumupCheckout(payment, payment.providerRef, env);
    if (verified === null) return json({ error: 'Could not confirm payment with SumUp.' }, 503);
    if (verified === 'invalid') return json({ error: 'Payment details did not match.' }, 502);
    if (verified === 'paid') await notifyPaid(env, accounts, payment.providerRef);
    return json({ status: verified });
  }
  return null;
}
