import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { URL } from 'node:url';

test('cache eviction eligibility changeset declares the evidence patch in frontmatter', (t) => {
  const changeset = new URL('../.changeset/cache-eviction-eligibility.md', import.meta.url);
  if (!existsSync(changeset)) {
    t.skip('Changesets removes the file when the release is versioned');
    return;
  }
  const text = readFileSync(changeset, 'utf8');
  assert.match(text, /^---\r?\n['"]@ctr\/evidence['"]: patch\r?\n---\r?\n/);
});
