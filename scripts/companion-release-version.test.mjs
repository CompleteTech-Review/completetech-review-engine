import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { execPath } from 'node:process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderReleaseVersionReport } from './companion-release-version.fixture.mjs';

const reviewedCommit = 'a'.repeat(40);
const current = { tag: 'v1.9.9', commit: 'b'.repeat(40) };
const cli = fileURLToPath(new URL('./companion-release-version.fixture.mjs', import.meta.url));

function sample(candidate = {}, currentV1 = current) {
  return {
    candidate: {
      tag: 'v1.10.0',
      reviewedCommit,
      signedTagCommit: reviewedCommit,
      authorizedSignatureVerified: true,
      compatibility: 'compatible',
      ...candidate,
    },
    currentV1,
  };
}

function expectDecision(input, decision, reason, context = reason) {
  const report = JSON.parse(renderReleaseVersionReport(input));
  assert.equal(report.decision, decision, context);
  assert.equal(report.reason, reason, context);
  assert.equal(
    report.proposedV1Target,
    decision === 'would_advance_v1' ? input.candidate.reviewedCommit : null,
    context,
  );
}

function runCli(input) {
  const result = spawnSync(execPath, [cli], {
    input,
    env: {},
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.ifError(result.error);
  return result;
}

test('evaluates compatible v1 patch and minor versions by numeric precedence', () => {
  for (const [tag, baseline] of [
    ['v1.9.10', current],
    ['v1.10.0', current],
    ['v1.10.0+build.001', current],
    ['v1.9007199254740993.0', { ...current, tag: 'v1.9007199254740992.0' }],
  ]) {
    expectDecision(sample({ tag }, baseline), 'would_advance_v1', 'compatible_stable_release', tag);
  }
});

test('distinguishes a confirmed initial release from an unknown or invalid v1 baseline', () => {
  const first = sample({ tag: 'v1.0.0' }, null);
  expectDecision(first, 'would_advance_v1', 'compatible_stable_release');
  expectDecision({ candidate: first.candidate }, 'incomplete', 'current_v1_unverified');
  expectDecision(
    sample({}, { ...current, tag: 'v1.9.9-rc.1' }),
    'incomplete',
    'current_v1_unverified',
  );
  expectDecision(
    sample({}, { ...current, commit: 'b'.repeat(39) }),
    'incomplete',
    'current_v1_unverified',
  );
});

test('retains v1 for prereleases, other majors, and breaking changes', () => {
  for (const tag of ['v1.10.0-rc.1', 'v1.10.0-01x+build.009', 'v2.0.0', 'v0.10.0']) {
    expectDecision(sample({ tag }), 'retain_v1', 'not_stable_v1', tag);
  }
  expectDecision(sample({ compatibility: 'breaking' }), 'retain_v1', 'breaking_change');
});

test('retains v1 for a replay, a downgrade, or an equally ranked build', () => {
  const replay = sample({
    tag: current.tag,
    reviewedCommit: current.commit,
    signedTagCommit: current.commit,
  });
  expectDecision(replay, 'retain_v1', 'not_newer_than_current');
  for (const tag of ['v1.9.8', 'v1.9.9+build.2']) {
    expectDecision(sample({ tag }), 'retain_v1', 'not_newer_than_current', tag);
  }
});

test('detects a claimed change to the target of the current exact release tag', () => {
  expectDecision(sample({ tag: current.tag }), 'retain_v1', 'immutable_exact_tag_conflict');
});

test('rejects malformed exact version tags', () => {
  for (const tag of [
    'v1',
    '1.10.0',
    'v01.10.0',
    'v1.010.0',
    'v1.10.00',
    'v1.10.0-rc.01',
    'v1.10.0-',
    'v1.10.0+a..b',
    'v1.10.0+',
    'v1.10.0 ',
    'v1.10.0\n',
  ]) {
    expectDecision(sample({ tag }), 'incomplete', 'invalid_candidate_tag', JSON.stringify(tag));
  }
});

test('requires explicit compatibility and verified release evidence for the reviewed commit', () => {
  expectDecision(sample({ compatibility: undefined }), 'incomplete', 'compatibility_unverified');
  for (const candidate of [
    { authorizedSignatureVerified: undefined },
    { authorizedSignatureVerified: 'true' },
    { reviewedCommit: reviewedCommit.toUpperCase() },
    { signedTagCommit: reviewedCommit.slice(1) },
  ]) {
    expectDecision(sample(candidate), 'incomplete', 'missing_verified_release_evidence');
  }
  expectDecision(
    sample({ signedTagCommit: current.commit }),
    'incomplete',
    'signed_tag_commit_mismatch',
  );
});

test('renders exact report bytes for equivalent inputs and through the CLI', () => {
  const input = sample();
  const reordered = {
    currentV1: { commit: current.commit, tag: current.tag },
    candidate: Object.fromEntries(Object.entries(input.candidate).reverse()),
  };
  const expected = `{
  "mode": "source_only_fixture",
  "decision": "would_advance_v1",
  "reason": "compatible_stable_release",
  "candidateTag": "v1.10.0",
  "reviewedCommit": "${reviewedCommit}",
  "signedTagCommit": "${reviewedCommit}",
  "currentExactTag": "v1.9.9",
  "currentV1Target": "${current.commit}",
  "proposedV1Target": "${reviewedCommit}"
}
`;
  assert.equal(renderReleaseVersionReport(input), expected);
  assert.equal(renderReleaseVersionReport(reordered), expected);
  const result = runCli(JSON.stringify(reordered));
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, expected);
});

test('uses a fixed CLI error and emits no report for malformed JSON', () => {
  const partial = runCli('{"candidate":');
  const invalid = runCli('invalid JSON');
  for (const result of [partial, invalid]) {
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim());
  }
  assert.equal(partial.stderr, invalid.stderr);
});
