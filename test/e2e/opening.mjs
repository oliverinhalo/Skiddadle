import assert from 'node:assert/strict';
import { SITE_NAME } from '../../src/shared/vars.ts';
import { SHOTS, SITE, phone } from './kit.mjs';

/** The site is opened with a poor signal, and the first files it needs do not come at once. It opens all the same. */
export default async function opening() {
  const lose = async (page, what, times) => {
    const lost = { times: 0 };
    await page.context().route(what, (route) => (lost.times < times ? (lost.times++, route.abort('connectionreset')) : route.continue()));
    return lost;
  };
  const script = async () => {
    const page = await phone('opening-script', { colorScheme: 'dark' });
    const lost = await lose(page, /\/assets\/index-[^/]*\.js$/, 3);
    let loads = 0;
    page.on('load', () => loads++);
    await page.goto(SITE);
    await page.getByText(`Poor signal. ${SITE_NAME} opens as soon as it can.`).waitFor();
    await page.screenshot({ path: `${SHOTS}/opening.png` });
    await page.getByRole('button', { name: 'Start a game' }).waitFor();
    assert.equal(lost.times, 3);
    assert.equal(loads, 2, 'the page was loaded again before its files could be');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('skiddadle.tries')), null);
  };
  const style = async () => {
    const page = await phone('opening-style');
    const lost = await lose(page, /\/assets\/index-[^/]*\.css$/, 2);
    await page.goto(SITE);
    await page.getByRole('button', { name: 'Start a game' }).waitFor();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.button, .slab')).borderRadius !== '0px' && [...document.querySelectorAll('link[rel=stylesheet]')].every((link) => link.sheet));
    assert.equal(lost.times, 2);
    await page.screenshot({ path: `${SHOTS}/opening-style.png` });
  };
  await Promise.all([script(), style()]);
}
