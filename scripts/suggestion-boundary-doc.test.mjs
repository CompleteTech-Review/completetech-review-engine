import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { URL } from 'node:url';

const changeset = readFileSync(
  new URL('../.changeset/scale-stress-assertions.md', import.meta.url),
  'utf8',
);
const doc = readFileSync(
  new URL('../docs/architecture/suggestion-boundary.md', import.meta.url),
  'utf8',
).replace(/\s+/g, ' ');

test('scale stress changeset has valid opening frontmatter delimiter', () => {
  assert.match(changeset, /^---\n'@ctr\/review': patch\n---\n/);
});

test('suggestion boundary documents strict JSON and rejected JSONC', () => {
  assert.match(doc, /Strict `\.json` files receive a `JSON\.parse` check on the prospective file/);
  assert.match(doc, /other extensions, including `\.jsonc`, are rejected/);
});
