// Copies settings and plugins into the native projects. Run with: SERVER_URL=... node scripts/sync.mjs [android|ios]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const only = process.argv[2];
execFileSync('npx', ['cap', 'sync', ...(only ? [only] : [])], { stdio: 'inherit', shell: process.platform === 'win32' });

// The offline page has to know where to go back to.
for (const file of ['android/app/src/main/assets/public/index.html', 'ios/App/App/public/index.html']) {
  if (existsSync(file)) writeFileSync(file, readFileSync(file, 'utf8').replace('__SERVER_URL__', process.env.SERVER_URL));
}
