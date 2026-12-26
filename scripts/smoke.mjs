// Checks a deployed copy really is this version and can make a game. Run with: node scripts/smoke.mjs <url> [build]
const [url, build] = process.argv.slice(2);
const tries = 24;
for (let i = 1; ; i++) {
  try {
    const live = await (await fetch(`${url}/version.json`, { cache: 'no-store' })).json();
    if (build && live.build !== build) throw new Error(`still serving ${live.build}`);
    const made = await fetch(`${url}/api/games`, { method: 'POST', body: '{}' });
    if (made.status !== 201) throw new Error(`making a game returned ${made.status}`);
    const { code } = await made.json();
    const page = await fetch(`${url}/${code}`);
    if (!page.ok || !(await page.text()).includes('id="root"')) throw new Error('join links do not open the site');
    console.log(`${url} is live and can make games (try ${i}).`);
    break;
  } catch (e) {
    if (i === tries) throw e;
    console.log(`Not ready yet: ${e.message}`);
    // A brand new workers.dev address can take a couple of minutes to appear.
    await new Promise((done) => setTimeout(done, 5000));
  }
}
