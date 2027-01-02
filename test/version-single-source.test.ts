import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const { version } = JSON.parse(read('package.json')) as { version: string };

/** The version lives only in package.json (docs/RELEASING.md, "Versioning"). */
describe('version has a single source', () => {
  it('README does not state a package version', () => {
    const readme = read('README.md');
    expect(readme).not.toContain(version);
    // Version-like tokens other than IP addresses (127.0.0.1, 0.0.0.0).
    const tokens = [...readme.matchAll(/(?<![\d.])\d+\.\d+\.\d+(?![\d.])/g)].map((m) => m[0]);
    expect(tokens).toEqual([]);
  });

  it('the release guide does not state the current version', () => {
    expect(read('docs/RELEASING.md')).not.toContain(version);
  });
});
