// Somebody else's copy of the site, with every setting changed that the README says they can change. It has to pass the same
// checks, or Ship never puts it online. Run with: node test/copy.mjs
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const folder = mkdtempSync(join(tmpdir(), 'skiddadle-copy-'));
process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\n');
for (const file of files) if (file) cpSync(file, join(folder, file), { recursive: true });
symlinkSync(resolve('node_modules'), join(folder, 'node_modules'));
// Which version of the apps this is comes from git.
for (const args of [['init', '-q'], ['add', '--all', '--', ':!node_modules']]) execFileSync('git', args, { cwd: folder });

function change(file, ...pairs) {
  let text = readFileSync(join(folder, file), 'utf8');
  for (const [from, to] of pairs) {
    if (!from.test(text)) throw new Error(`${file} has nothing like ${from}`);
    text = text.replace(from, to);
  }
  writeFileSync(join(folder, file), text);
}
change('src/shared/vars.ts',
  [/SITE_NAME = .*;/, `SITE_NAME = "Jo's Park & Hide";`],
  [/REPO_URL = .*;/, "REPO_URL = 'https://github.com/jo/park';"],
  [/ADDRESSES = .*;/, "ADDRESSES = ['play.example.com'];"],
  [/game: \{ amount: \d+/, 'game: { amount: 250'],
  [/lifetime: \{ amount: \d+/, 'lifetime: { amount: 1999']);
change('wrangler.jsonc',
  [/"vars": \{[^}]*\}/, '"vars": { "FREE_HOSTING": "true" }'],
  [/"ai": .*\n/, '\n'],
  [/"limit": 40\b/, '"limit": 60'],
  [/"limit": 5\b/, '"limit": 20'],
  [/"0 9 \* \* 1"/, '"0 7 * * 5"']);

const run = (...args) => new Promise((done) => {
  const child = spawn('npm', ['run', '-s', ...args], { cwd: folder, stdio: 'inherit', env: { ...process.env, GITHUB_REPOSITORY: 'jo/park' } });
  child.on('exit', (code) => done(code === 0));
});
// The tests read what the build made, just as they do on GitHub.
let fine = await run('typecheck') && await run('build');
if (fine) {
  const [page, manifest] = ['index.html', 'manifest.webmanifest'].map((file) => readFileSync(join(folder, 'dist', file), 'utf8'));
  const named = !/Skidaddle/.test(page + manifest) && page.includes('<title>Jo&#39;s Park &#38; Hide</title>') && JSON.parse(manifest).name === "Jo's Park & Hide";
  if (!named) console.error('The page still has the old name in it.');
  fine = await run('test') && named;
}
process.exit(fine ? 0 : 1);
