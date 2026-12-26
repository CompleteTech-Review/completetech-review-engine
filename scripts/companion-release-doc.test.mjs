import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';
import assert from 'node:assert/strict';

const doc = readFileSync(new URL('../docs/releases.md', import.meta.url), 'utf8');
const companion = doc.split('## Companion GitHub Action')[1];

test('companion release guidance states requirements without executable publishing instructions', () => {
  assert.ok(companion);
  assert.match(companion, /Publishing and promotion are the\s+owner's responsibility/);
  assert.match(companion, /reviewed release script is still missing/);
  assert.match(companion, /signed by an authorized release signer/);
  assert.match(
    companion,
    /After promotion, verify\s+that `v1` and the signed exact tag resolve to the reviewed commit/,
  );
  assert.match(companion, /No live release or promotion is demonstrated/);
  assert.doesNotMatch(companion, /```|\bgit\s+(?:push|tag|fetch)\b|\b(?:POST|PATCH)\s+\/repos\//);
});
