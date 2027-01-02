import assert from 'node:assert/strict';
import { SITE, out, phone } from './kit.mjs';

/** An account, by somebody who does everything that ordinary people do by accident. */
export default async function account() {
  const name = '<img src=x onerror=alert(1)> Fairweather';
  const password = 'correct horse battery';
  const ann = await phone('ann');
  const alerts = [];
  ann.on('dialog', (it) => { alerts.push(it.message()); void it.dismiss(); });
  await ann.route('https://checkout.sumup.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Pay here</h1>' }));
  const sheet = ann.locator('.account-sheet');
  const go = sheet.locator('.slab.go');
  const open = () => ann.getByRole('button', { name: /^(Accounts & scores|Signed in as)/ }).click();
  await ann.goto(SITE);
  // The signal goes before all of the app is here. It waits, and does not load the page again, which would leave nothing of it.
  await ann.context().setOffline(true);
  await open();
  await sheet.getByRole('button', { name: 'Create account' }).first().click();
  await sheet.getByLabel('Your name').fill(name);
  await ann.waitForTimeout(3000);
  await sheet.getByLabel('Email').fill('Ann@Example.com');
  await sheet.getByLabel('Password').fill(password);
  await sheet.getByRole('checkbox').check();

  // Still no signal, and then on its side and in the dark. Nothing that was typed goes.
  await go.click();
  await sheet.getByRole('alert').getByText('Could not reach the server').waitFor();
  assert.equal(await sheet.locator('[aria-invalid]').count(), 0, 'the password is blamed for the signal');
  // The first file that is asked for when the signal is back still fails, as it can.
  let refused = 0;
  await ann.route('**/assets/Game-*.js', (route) => (refused++ ? route.continue() : route.abort('internetdisconnected')));
  const there = ann.waitForResponse('**/assets/Game-*.js');
  await ann.context().setOffline(false);
  await ann.setViewportSize({ width: 844, height: 390 });
  await ann.emulateMedia({ colorScheme: 'dark' });
  assert.equal(await sheet.getByLabel('Email').inputValue(), 'Ann@Example.com');
  await ann.setViewportSize({ width: 390, height: 844 });
  await ann.emulateMedia({ colorScheme: 'light' });

  await there;

  // Back goes back one step, and the code sent first is no good after the second.
  await go.click();
  await sheet.getByLabel('Email code').waitFor();
  await ann.goBack();
  assert.equal(await sheet.getByLabel('Email').inputValue(), 'Ann@Example.com');
  assert.equal(await sheet.getByLabel('Password').inputValue(), password);
  await go.click();
  await sheet.getByLabel('Email code').waitFor();
  // Off to read the email, and the phone throws the page away. It opens where it was.
  await ann.reload();
  await sheet.getByLabel('Email code').waitFor();
  const sent = out.mails.length;
  await ann.press('Send another code');
  await ann.getByText('A new code is on its way.').first().waitFor();
  assert.equal(out.mails.length, sent + 1);
  const right = out.code('ann@example.com');
  await sheet.getByLabel('Email code').fill(right === '123456' ? '654321' : '123456');
  await go.click();
  await sheet.locator('.code-field input[aria-invalid="true"]').waitFor();
  await sheet.getByLabel('Email code').fill(right);
  await go.click();
  await ann.getByText('Your free game pass is ready.').first().waitFor();

  // Two taps on Buy are one payment, and the signal goes right after it.
  await sheet.getByRole('button', { name: 'Passes' }).click();
  await sheet.getByText('Hosting is free here').waitFor();
  await ann.route('**/api/payments/prices', (route) => route.fulfill({ json: { game: 100, lifetime: 1000, hosting: 'closed' } }));
  await sheet.getByRole('button', { name: 'You', exact: true }).click();
  await sheet.getByRole('button', { name: 'Passes' }).click();
  await sheet.getByText('Passes are not on sale here yet.').waitFor();
  await ann.route('**/api/payments/prices', (route) => route.fulfill({ json: { game: 100, lifetime: 1000, hosting: 'sold' } }));
  await sheet.getByRole('button', { name: 'You', exact: true }).click();
  await sheet.getByRole('button', { name: 'Passes' }).click();
  await sheet.getByText('1 game to host').waitFor();
  await sheet.getByRole('checkbox').check();
  await go.dblclick();
  await ann.waitForURL(/checkout\.sumup/);
  assert.equal(out.checkouts.length, 1);
  out.checkouts[0].status = 'PAID';
  await ann.goto(SITE);
  await open();
  await sheet.getByRole('button', { name: 'Passes' }).click();
  await sheet.getByText('2 games to host').waitFor();
  assert.equal(out.checkouts.length, 1);

  // A long name fits, however large the letters, and does nothing but stand there.
  await sheet.getByRole('button', { name: 'You', exact: true }).click();
  await sheet.getByText('Fairweather').waitFor();
  await ann.evaluate(() => void (document.documentElement.style.fontSize = '200%'));
  // Once it has come in from the side.
  await sheet.evaluate((it) => Promise.allSettled(it.getAnimations({ subtree: true }).filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished)));
  assert.deepEqual(await sheet.evaluate((it) => [...it.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.tagName)), []);
  await ann.evaluate(() => void (document.documentElement.style.fontSize = ''));

  // Gone for good, with the password.
  await sheet.getByRole('button', { name: 'Delete account' }).click();
  await sheet.getByText('the 2 games you have left to host').waitFor();
  await sheet.getByLabel('Your password').fill('not the password');
  await ann.press('Delete my account');
  await sheet.getByText('That password is not correct.').waitFor();
  await sheet.getByLabel('Your password').fill(password);
  await ann.press('Delete my account');
  await ann.getByText('Your account is deleted.').first().waitFor();
  await sheet.getByRole('button', { name: 'Create account' }).first().waitFor();
  assert.deepEqual(alerts, []);
  // And the part that did not load in the beginning has done so since.
  await ann.goBack();
  await ann.press('Play against bots');
  await ann.getByText(/^Zone set/).waitFor();
}
