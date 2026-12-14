import { readFileSync } from 'node:fs';
import process from 'node:process';

const EXACT_TAG =
  /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

function parseReleaseTag(tag) {
  const match = typeof tag === 'string' ? EXACT_TAG.exec(tag) : null;
  if (!match || match[0] !== tag) return null;

  const [, major, minor, patch, prerelease, build] = match;
  if (prerelease?.split('.').some((id) => id === '' || /^0\d+$/.test(id))) return null;
  if (build?.split('.').includes('')) return null;

  return { tag, major, minor: BigInt(minor), patch: BigInt(patch), prerelease };
}

function parseCommit(sha) {
  return typeof sha === 'string' && sha.length === 40 && /^[a-f0-9]+$/.test(sha) ? sha : null;
}

function isStableV1(version) {
  return version?.major === '1' && version.prerelease === undefined;
}

function hasHigherPrecedence(version, baseline) {
  if (version.minor !== baseline.minor) return version.minor > baseline.minor;
  return version.patch > baseline.patch;
}

function assessPromotion(candidate, current, firstRelease) {
  const { version, reviewedCommit, signedTagCommit } = candidate;
  if (!version) return { decision: 'incomplete', reason: 'invalid_candidate_tag' };
  if (!firstRelease && (!isStableV1(current.version) || !current.commit)) {
    return { decision: 'incomplete', reason: 'current_v1_unverified' };
  }
  if (!isStableV1(version)) {
    return { decision: 'retain_v1', reason: 'not_stable_v1' };
  }
  if (
    version.tag === current.version?.tag &&
    signedTagCommit &&
    signedTagCommit !== current.commit
  ) {
    return { decision: 'retain_v1', reason: 'immutable_exact_tag_conflict' };
  }
  if (current.version && !hasHigherPrecedence(version, current.version)) {
    return { decision: 'retain_v1', reason: 'not_newer_than_current' };
  }
  if (candidate.compatibility === 'breaking') {
    return { decision: 'retain_v1', reason: 'breaking_change' };
  }
  if (candidate.compatibility !== 'compatible') {
    return { decision: 'incomplete', reason: 'compatibility_unverified' };
  }
  if (candidate.authorizedSignatureVerified !== true || !reviewedCommit || !signedTagCommit) {
    return { decision: 'incomplete', reason: 'missing_verified_release_evidence' };
  }
  if (reviewedCommit !== signedTagCommit) {
    return { decision: 'incomplete', reason: 'signed_tag_commit_mismatch' };
  }
  return { decision: 'would_advance_v1', reason: 'compatible_stable_release' };
}

// Compare a synthetic proposed release with one recorded v1 baseline. An explicit null
// currentV1 models a first release whose compatibility uses the accepted Action manifest.
export function renderReleaseVersionReport(input) {
  const { candidate: proposed, currentV1 } = input ?? {};
  const candidate = {
    version: parseReleaseTag(proposed?.tag),
    reviewedCommit: parseCommit(proposed?.reviewedCommit),
    signedTagCommit: parseCommit(proposed?.signedTagCommit),
    authorizedSignatureVerified: proposed?.authorizedSignatureVerified,
    compatibility: proposed?.compatibility,
  };
  const current = {
    version: parseReleaseTag(currentV1?.tag),
    commit: parseCommit(currentV1?.commit),
  };
  const { decision, reason } = assessPromotion(candidate, current, currentV1 === null);
  const report = {
    mode: 'source_only_fixture',
    decision,
    reason,
    candidateTag: candidate.version?.tag ?? null,
    reviewedCommit: candidate.reviewedCommit,
    signedTagCommit: candidate.signedTagCommit,
    currentExactTag: current.version?.tag ?? null,
    currentV1Target: current.commit,
    proposedV1Target: decision === 'would_advance_v1' ? candidate.reviewedCommit : null,
  };
  return JSON.stringify(report, null, 2) + '\n';
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    process.stderr.write('Expected a JSON release-version fixture on stdin.\n');
    return 2;
  }

  process.stdout.write(renderReleaseVersionReport(input));
  return 0;
}

if (import.meta.main) process.exitCode = main();
