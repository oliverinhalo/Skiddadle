// Names the current version of the Android app itself, from the files that go into it.
// The website and the app both carry this name, so the website can tell when an installed app is
// out of date, and nobody is asked to update an app that has not changed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function shellId(): string {
  let files: string[];
  try {
    files = execFileSync('git', ['ls-files', '-z', 'android', 'app-shell', 'capacitor.config.ts', 'scripts/sync.mjs'], { encoding: 'utf8' })
      .split('\0').filter((f) => f && !/\/(test|androidTest)\//.test(f)).sort();
  } catch {
    return ''; // Not a git checkout. Nothing will offer an update.
  }
  const hash = createHash('sha256');
  for (const f of files) hash.update(`${f}\0`).update(readFileSync(f)).update('\0');
  const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, { version: string }> };
  for (const [name, { version }] of Object.entries(packages)) {
    if (/^node_modules\/@capacitor/.test(name) && !/\/(cli|ios)$/.test(name)) hash.update(`${name}@${version}\0`);
  }
  return hash.digest('hex').slice(0, 12);
}
