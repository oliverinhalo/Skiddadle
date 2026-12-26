// Copies settings and plugins into the native projects. Run with: SERVER_URL=... node scripts/sync.mjs [android|ios]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { shellId } from './shell.ts';

const only = process.argv[2];
// Before anything is copied, so that it matches the name the website works out for itself.
const shell = shellId();
execFileSync('npx', ['cap', 'sync', ...(only ? [only] : [])], { stdio: 'inherit', shell: process.platform === 'win32' });

// The offline page has to know where to go back to.
for (const file of ['android/app/src/main/assets/public/index.html', 'ios/App/App/public/index.html']) {
  if (existsSync(file)) writeFileSync(file, readFileSync(file, 'utf8').replace('__SERVER_URL__', process.env.SERVER_URL));
}

// Lets the app say which version of itself it is. See scripts/shell.ts.
const assets = 'android/app/src/main/assets/public';
if (existsSync(assets)) writeFileSync(`${assets}/shell.txt`, shell);
