import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// GHSA-jqcg-44mw-7w3h: proxy-addr < 2.0.8 must not resolve in this package.
const lock = JSON.parse(
  readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'),
) as { packages: Record<string, { version?: string }> };

const atLeast = (v: string, min: number[]): boolean => {
  const p = v.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((p[i] ?? 0) !== min[i]) return (p[i] ?? 0) > (min[i] ?? 0);
  }
  return true;
};

describe('lockfile resolution (GHSA-jqcg-44mw-7w3h)', () => {
  it('resolves every proxy-addr at >= 2.0.8', () => {
    const found = Object.entries(lock.packages).filter(
      ([k]) => k === 'node_modules/proxy-addr' || k.endsWith('/node_modules/proxy-addr'),
    );
    expect(found.length).toBeGreaterThan(0);
    for (const [, meta] of found) {
      expect(atLeast(meta.version ?? '0.0.0', [2, 0, 8])).toBe(true);
    }
  });
});
