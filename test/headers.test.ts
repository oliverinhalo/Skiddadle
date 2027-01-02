import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { INLINE, pageHeaders } from '../src/shared/headers';

it('lets the lines in the page itself run, and no others', () => {
  const inside = [...readFileSync('index.html', 'utf8').matchAll(/<script>(.*?)<\/script>/gs)].map(([, lines]) => lines);
  expect(inside).toHaveLength(1);
  expect(INLINE).toBe(`sha256-${createHash('sha256').update(inside[0]).digest('base64')}`);
  const rules = pageHeaders(new URL('https://example.com/'))['content-security-policy'].split('; ').find((rule) => rule.startsWith('script-src'))!;
  expect(rules).toContain(`'${INLINE}'`);
  expect(rules).not.toContain('unsafe');
});
