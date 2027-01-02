// Plays whole games in real browsers against the built site, all at once. Run `npm run build` first, then `npm run e2e`.
// Add names to play only those, or "2/4" for the second of four parts.
import assert from 'node:assert/strict';
import { SHOTS, SITE, broken, close, pages } from './kit.mjs';

/** Each is a file here. The longest first, so that every part of "2/4" gets one of those. */
const GAMES = [
  'rounds', 'compass', 'questions', 'catching', 'signal', 'patchy', 'friends', 'rescue', 'teams', 'indoors', 'tag', 'practice',
  'talk', 'bluetooth', 'layouts', 'updates', 'recovery', 'vip', 'door', 'account', 'admin', 'referee', 'saved', 'plans',
  'streets', 'opening', 'crowd',
];

let failed = false;
try {
  for (let i = 0; ; i++) {
    if (await fetch(`${SITE}/api/where`).then((r) => r.ok, () => false)) break;
    if (i > 150) throw new Error('The server did not start.');
    await new Promise((done) => setTimeout(done, 200));
  }
  // The app trusts join links only if this file is served as it is.
  const links = await (await fetch(`${SITE}/.well-known/assetlinks.json`)).json();
  assert.equal(links[0].target.package_name, 'app.skiddadle');
  const page = await fetch(`${SITE}/BCDFG`);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  // Chat apps show these beside a shared link.
  const html = await page.text();
  assert.match(html, /og:title" content="Join game BCDFG on Skidaddle"/);
  assert.ok(html.includes(`${SITE}/preview.png`), 'the preview picture needs a whole address');
  assert.equal((await fetch(`${SITE}/preview.png`)).headers.get('content-type'), 'image/png');
  const [, part, parts] = process.argv[2]?.match(/^(\d+)\/(\d+)$/) ?? [];
  const only = part ? GAMES.filter((_, i) => i % parts === part - 1) : process.argv.slice(2);
  for (const name of only.filter((n) => !GAMES.includes(n))) {
    failed = true;
    console.error(`FAIL ${name}: there is no such game. There are ${GAMES.join(', ')}.`);
  }
  await Promise.all(GAMES.filter((name) => !only.length || only.includes(name)).map(async (name) => {
    const from = Date.now();
    try {
      await (await import(`./${name}.mjs`)).default();
      console.log(`ok   ${name} (${Math.round((Date.now() - from) / 1000)} s)`);
    } catch (e) {
      failed = true;
      console.error(`FAIL ${name}\n${e.stack}`);
    }
  }));
  if (broken.length) {
    failed = true;
    console.error(`Errors on the page:\n${broken.join('\n')}`);
  }
  if (failed) for (const [name, page] of pages) await page.screenshot({ path: `${SHOTS}/${name}.png` }).catch(() => {});
} finally {
  await close();
}
process.exit(failed ? 1 : 0);
