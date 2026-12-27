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

const guidance = companion.replace(/\s+/g, ' ');

test('exact tags are checked and verified before create-only publication', () => {
  assert.match(guidance, /check that the exact tag is absent on the remote/i);
  assert.match(
    guidance,
    /verify the signed tag before publication[\s\S]*signature[\s\S]*authorization[\s\S]*target commit/i,
  );
  assert.match(guidance, /create the remote exact tag only if it is still absent/i);
  assert.match(guidance, /if the exact tag already exists[\s\S]*stop/i);
});

test('v1 promotion rejects stale remote state', () => {
  assert.match(
    guidance,
    /move `v1` only if its remote value is still the value verified before promotion/i,
  );
  assert.match(guidance, /conditional update[\s\S]*expected[\s\S]*verified/i);
  assert.match(guidance, /if the remote value has changed[\s\S]*stop and re-evaluate/i);
  assert.match(guidance, /initial creation[\s\S]*only if `v1` is still absent/i);
});
