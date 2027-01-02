import assert from 'node:assert/strict';
import { SHOTS, metres, out, phone, shop } from './kit.mjs';

/** Where hosting takes a pass: somebody new makes an account on the way to their first game, which is free, and buys the second. */
export default async function passes() {
  const site = await shop();
  const nia = await phone('passes-nia');
  const sheet = nia.locator('.account-sheet');
  await nia.goto(site);
  await nia.press('Start a game');
  await nia.getByLabel('Your name').fill('Nia');
  await nia.press('Make the game');
  await nia.getByRole('heading', { name: 'First, an account' }).waitFor();
  await nia.screenshot({ path: `${SHOTS}/passes-account.png` });
  // Their name is known by now.
  assert.equal(await sheet.getByLabel('Your name').inputValue(), 'Nia');
  await sheet.getByLabel('Email').fill('nia@example.com');
  await sheet.getByLabel('Password').fill('correct horse battery');
  await sheet.getByRole('checkbox').check();
  await sheet.locator('.slab.go').click();
  await sheet.getByLabel('Email code').waitFor();
  // The browser throws the page away while they read their email, as phones do.
  await nia.goto(site);
  await sheet.getByLabel('Email code').waitFor();
  await nia.screenshot({ path: `${SHOTS}/passes-code.png` });
  await sheet.getByLabel('Email code').fill(out.code('nia@example.com'));
  await sheet.locator('.slab.go').click();
  // And on to the game they wanted.
  await nia.locator('.big-code').waitFor();
  const code = new URL(nia.url()).pathname.slice(1);
  await nia.screenshot({ path: `${SHOTS}/passes-lobby.png` });

  // Joining takes no account.
  const bob = await phone('passes-bob', { at: metres(40, 30) });
  await bob.goto(`${site}/${code}`);
  await bob.getByLabel('Your name').fill('Bob');
  await bob.press('Join game');
  await bob.locator('.waiting-line').waitFor();
  const play = async () => {
    await nia.press('Start the game');
    for (const page of [nia, bob]) await page.locator('.reveal').waitFor();
    for (const page of [nia, bob]) await page.locator('.reveal').waitFor({ state: 'detached' });
    await nia.press('Menu');
    await nia.press('End game');
    await nia.press('End it for everyone');
    await nia.getByRole('heading', { name: /win$/ }).waitFor();
  };
  const draw = async () => {
    await nia.press('Draw the zone');
    await nia.press('Use this zone');
  };
  // A second one waits for Saturday. Both can be made with the one free pass, which goes to whichever starts first.
  await nia.goto(site);
  await nia.press('Start a game');
  await nia.locator('.big-code').waitFor();
  const saturday = new URL(nia.url()).pathname.slice(1);
  assert.notEqual(saturday, code);
  await draw();
  await nia.goto(`${site}/${code}`);
  await draw();
  await play();
  // One pass is for the whole game, however many rounds.
  await nia.press('Play again');
  await nia.locator('.big-code').waitFor();
  await play();
  await nia.press('Leave');

  await nia.route('https://checkout.sumup.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Pay here</h1>' }));
  const pay = async () => {
    const before = out.checkouts.length;
    await sheet.getByRole('checkbox').check();
    await sheet.locator('.slab.go').click();
    await nia.waitForURL(/checkout\.sumup/);
    const paid = out.checkouts.slice(before).find((it) => it.redirect_url.startsWith(site));
    paid.status = 'PAID';
    await nia.goto(paid.redirect_url);
    await nia.getByText('Your pass is ready').waitFor();
    await nia.getByText('1 game to host').waitFor();
    assert.equal(await nia.getByRole('button', { name: /^Buy/ }).count(), 0);
  };

  // The next one is not free.
  await nia.press('Start a game');
  await nia.getByRole('heading', { name: 'Get a hosting pass' }).waitFor();
  await nia.screenshot({ path: `${SHOTS}/passes-buy.png` });
  await sheet.getByRole('checkbox').check();
  out.is.paymentsDown = true;
  await sheet.locator('.slab.go').click();
  await sheet.getByText('The payment page did not open, and nothing was paid.').waitFor();
  await nia.screenshot({ path: `${SHOTS}/passes-down.png` });
  out.is.paymentsDown = false;
  await pay();
  await nia.screenshot({ path: `${SHOTS}/passes-paid.png` });
  await sheet.locator('.payment').getByRole('button', { name: 'Start a game' }).click();
  await nia.locator('.big-code').waitFor();
  const third = new URL(nia.url()).pathname.slice(1);
  assert.ok(![code, saturday].includes(third));
  await draw();
  await bob.goto(`${site}/${third}`);
  await bob.press('Join game');
  await bob.locator('.waiting-line').waitFor();
  await play();
  await nia.press('Leave');

  // Saturday: everyone is here, and it turns out that there is no pass left.
  await bob.goto(`${site}/${saturday}`);
  await bob.press('Join game');
  await bob.locator('.waiting-line').waitFor();
  await nia.goto(`${site}/${saturday}`);
  await nia.press('Start the game');
  await nia.getByRole('heading', { name: 'Get a hosting pass' }).waitFor();
  await nia.screenshot({ path: `${SHOTS}/passes-lobby-buy.png` });
  await pay();
  await nia.screenshot({ path: `${SHOTS}/passes-lobby-paid.png` });
  await sheet.getByRole('button', { name: 'Back to your game' }).click();
  await nia.locator('.big-code').waitFor();
  assert.equal(new URL(nia.url()).pathname.slice(1), saturday);
  await play();
}
