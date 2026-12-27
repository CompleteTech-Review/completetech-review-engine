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

function assertExactTagGuidance(text) {
  assert.match(text, /check that the exact tag is absent on the remote/i);
  assert.match(
    text,
    /verify the signed tag before publication[^.]*\bsignature\b[^.]*\bauthorization\b[^.]*\btarget commit\b/i,
  );
  assert.match(text, /create the remote exact tag only if it is still absent/i);
  assert.match(text, /if the exact tag already exists[^.]*\bstop\b/i);
}

function assertV1PromotionGuidance(text) {
  assert.match(
    text,
    /move `v1` only if its remote value is still the value verified before promotion/i,
  );
  assert.match(text, /conditional update[^.]*\bverified\b[^.]*\bexpected old value\b/i);
  assert.match(text, /if the remote value has changed[^.]*\bstop and re-evaluate\b/i);
  assert.match(text, /initial creation[^.]*only if `v1` is still absent/i);
}

function replaceRequired(text, target, replacement) {
  const updated = text.replace(target, replacement);
  assert.notEqual(updated, text);
  return updated;
}

test('exact tags are checked and verified before create-only publication', () => {
  assertExactTagGuidance(guidance);
});

test('v1 promotion rejects stale remote state', () => {
  assertV1PromotionGuidance(guidance);
});

test('conditional update assertion matches verified before expected old value in one sentence', () => {
  const unverifiedExpected = replaceRequired(
    guidance,
    'with that verified value as the expected old value',
    'with an unverified expected old value',
  );
  assert.throws(() => assertV1PromotionGuidance(unverifiedExpected), assert.AssertionError);

  const [beforePinning, afterPinning] = guidance.split('Workflows that need reproducible runs');
  assert.ok(afterPinning);
  const withoutLaterVerified = `${beforePinning}Workflows that need reproducible runs${afterPinning.replace(/\bverified\b/gi, 'recorded')}`;
  assert.notEqual(withoutLaterVerified, guidance);
  assertV1PromotionGuidance(withoutLaterVerified);
});

test('tag and promotion assertions stay within their intended sentences', () => {
  const missingPrePubChecks = replaceRequired(
    guidance,
    "Verify the signed tag before publication: check its signature against independently trusted signer material, the signer's authorization, and its target commit.",
    'Verify the signed tag before publication.',
  );
  assert.throws(() => assertExactTagGuidance(missingPrePubChecks), assert.AssertionError);

  const replacesExistingTag = replaceRequired(
    guidance,
    'If the exact tag already exists, stop and investigate; never replace it.',
    'If the exact tag already exists, replace it.',
  );
  assert.throws(() => assertExactTagGuidance(replacesExistingTag), assert.AssertionError);

  const ignoresStaleRemote = replaceRequired(
    guidance,
    'If the remote value has changed or the update is rejected, stop and re-evaluate the release history, compatibility and candidate before trying again.',
    'If the remote value has changed or the update is rejected, force-push anyway.',
  );
  assert.throws(() => assertV1PromotionGuidance(ignoresStaleRemote), assert.AssertionError);

  const unconditionalInitialCreation = replaceRequired(
    guidance,
    'For initial creation, create the ref only if `v1` is still absent using an atomic create-only operation; if it is present or creation is rejected, stop and re-evaluate.',
    'For initial creation, create the ref unconditionally. Another sentence mentions only if `v1` is still absent.',
  );
  assert.throws(
    () => assertV1PromotionGuidance(unconditionalInitialCreation),
    assert.AssertionError,
  );
});
