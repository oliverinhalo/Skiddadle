import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { codeAt } from '../../src/server/totp.ts';
import { SITE, out, phone } from './kit.mjs';

/** The admin's password opens nothing until the code from the authenticator app does. Then a copy of everything, there and back. */
export default async function admin() {
  const password = 'correct horse battery';
  const boss = await phone('boss');
  const sheet = boss.locator('.sheet').last();
  const panel = boss.locator('.second-step');
  const menu = async (page) => {
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.press('Admin panel');
  };
  await boss.goto(SITE);
  await boss.getByRole('button', { name: /^(Accounts & scores|Signed in as)/ }).click();
  await sheet.getByRole('button', { name: 'Create account' }).first().click();
  await sheet.getByLabel('Your name').fill('Boss');
  await sheet.getByLabel('Email').fill('boss@example.com');
  await sheet.getByLabel('Password').fill(password);
  await sheet.getByRole('checkbox').check();
  await sheet.locator('.slab.go').click();
  await sheet.getByLabel('Email code').waitFor();
  await sheet.getByLabel('Email code').fill(out.code('boss@example.com'));
  await sheet.locator('.slab.go').click();
  await boss.getByText('Your free game pass is ready.').first().waitFor();
  await boss.goto(SITE);
  await menu(boss);
  await boss.press('Email me a code to begin');
  await panel.getByLabel('Email code').waitFor();
  await panel.getByLabel('Email code').fill(out.code('boss@example.com'));
  await boss.press('Continue');
  await panel.getByRole('img', { name: /authenticator/ }).waitFor();
  await boss.screenshot({ path: 'test-results/admin-app.png' });
  const secret = (await panel.locator('code').innerText()).replaceAll(' ', '');
  assert.ok((await panel.getByRole('link').getAttribute('href')).includes(secret));
  await panel.getByLabel('Code from your').fill('000000');
  await boss.press('Open the admin panel');
  await panel.getByText('That code is not correct.').waitFor();
  const step = Math.floor(Date.now() / 30_000);
  await panel.getByLabel('Code from your').fill(await codeAt(secret, step));
  await boss.press('Open the admin panel');
  await boss.getByText(/^\d+ verified accounts?\./).waitFor();

  const [download] = await Promise.all([boss.waitForEvent('download'), boss.press('Download a copy')]);
  const file = `test-results/${download.suggestedFilename()}`;
  await download.saveAs(file);
  const copy = JSON.parse(readFileSync(file, 'utf8'));
  // Other games on this server may have made accounts too.
  const mine = copy.tables.accounts.find((it) => it.email === 'boss@example.com');
  assert.ok(mine, 'the copy lacks an account');
  copy.tables.accounts.push({ ...mine, id: 'e'.repeat(32), email: 'back@example.com', name: 'Back Again' });
  writeFileSync(file, JSON.stringify(copy));
  await boss.getByLabel('Copy to put back').setInputFiles(file);
  await boss.getByText('Put back 1 missing entry.').first().waitFor();
  await boss.getByLabel('Copy to put back').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"tables":{}}') });
  await boss.getByText('That file is not a copy from here.').waitFor();
  await boss.press('View all accounts');
  await boss.getByText('back@example.com').waitFor();

  // It stays open for a while on that phone. On another one the password is not enough, and a code works once.
  await boss.goto(SITE);
  await menu(boss);
  await boss.getByText(/^\d+ verified accounts?\./).waitFor();
  // SumUp turns somebody away. Whoever runs the site is the one who can do something about that.
  out.is.paymentsDown = true;
  for (let i = 0; i < 2; i++) assert.equal(await boss.evaluate(() => fetch('/api/payments/checkout', { method: 'POST', body: '{"pass":"game"}' }).then((r) => r.status)), 502);
  out.is.paymentsDown = false;
  await boss.goto(SITE);
  await menu(boss);
  await boss.getByText(/^SumUp did not open the payment page the last 2 times/).waitFor();
  await boss.screenshot({ path: 'test-results/admin-refused.png' });
  // How much of Cloudflare's free plan the day's games have used.
  await boss.getByText('Room on the free plan').scrollIntoViewIfNeeded();
  await boss.getByText(/^Cloudflare’s free plan carries about 28 hours of games a day/).waitFor();
  await boss.getByText('Games today').waitFor();
  await boss.screenshot({ path: 'test-results/admin-room.png' });
  // Somebody without an account has something to say, and it is there the next time the panel opens.
  const kim = await phone('kim', { colorScheme: 'dark' });
  await kim.goto(SITE);
  await kim.getByRole('button', { name: 'More', exact: true }).click();
  await kim.press('Something wrong? Tell us');
  await kim.getByLabel('What went wrong').fill('The ping sound is too quiet on a windy day.\nCould it be louder?');
  await kim.getByLabel('Your email').fill('kim@example.com');
  await kim.still('.sheet textarea');
  await kim.screenshot({ path: 'test-results/tell.png' });
  // And something breaks on that phone, which says so by itself.
  await kim.evaluate(() => dispatchEvent(new ErrorEvent('error', { error: Object.assign(new TypeError('the wind is undefined'), { stack: `at blow (${location.origin}/assets/index-abc.js:1:234)` }) })));
  await kim.press('Send');
  await kim.getByText('Sent. Thank you.').waitFor();
  await kim.close();
  assert.ok(out.mails.some((it) => it.to === 'boss@example.com' && it.text.includes('Answer to: kim@example.com')), 'nobody was told');
  await boss.goto(SITE);
  await menu(boss);
  const said = boss.locator('.told li', { hasText: 'The ping sound is too quiet' });
  await said.getByRole('link', { name: 'kim@example.com' }).waitFor();
  await boss.locator('.told').scrollIntoViewIfNeeded();
  await boss.screenshot({ path: 'test-results/admin-told.png' });
  await said.getByRole('button', { name: 'Done' }).click();
  await boss.press('Undo');
  await said.getByRole('button', { name: 'Done' }).click();
  await boss.getByText('Nothing to read.').waitFor();
  const broke = boss.locator('li', { hasText: 'TypeError: the wind is undefined' });
  await broke.getByText('index-abc.js:1:234').waitFor();
  await broke.scrollIntoViewIfNeeded();
  await boss.screenshot({ path: 'test-results/admin-broke.png' });
  // With more than one admin, each can see what the others did.
  const did = boss.locator('.did li');
  assert.match(await did.first().innerText(), /^Put a copy back\nboss@example\.com, /);
  assert.deepEqual(await boss.locator('.did b').allInnerTexts(), ['Put a copy back', 'Downloaded a copy of everything', 'Set up an authenticator app']);
  await boss.getByRole('heading', { name: 'What admins did' }).evaluate((h) => h.scrollIntoView({ block: 'center' }));
  await boss.screenshot({ path: 'test-results/admin-did.png' });
  const other = await phone('other');
  await other.goto(SITE);
  await other.getByRole('button', { name: /^(Accounts & scores|Signed in as)/ }).click();
  await other.getByLabel('Email').fill('boss@example.com');
  await other.getByLabel('Password').fill(password);
  await other.locator('.account-sheet .slab.go').click();
  await other.getByText('Nothing here yet.').waitFor();
  await other.goto(SITE);
  await menu(other);
  const code = other.getByLabel('Code from your');
  await code.fill(await codeAt(secret, step));
  await other.press('Open the admin panel');
  await other.getByText('That code is not correct.').waitFor();
  await other.screenshot({ path: 'test-results/admin-code.png' });
  await code.fill(await codeAt(secret, step + 1));
  await other.press('Open the admin panel');
  await other.getByText(/^\d+ verified accounts?\./).waitFor();
}
