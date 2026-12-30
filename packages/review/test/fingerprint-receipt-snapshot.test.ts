import { expect, it } from 'vitest';
import { projectPostedFingerprintHistory } from '../src/posted-fingerprint-history.js';
import type {
  PostedFingerprintReceiptBatch,
  PostedFingerprintReceiptObservation,
} from '../src/posted-fingerprint-history.js';

const scope = {
  tenantId: 'tenant',
  repository: 'sample/repo',
  pullRequestNumber: 7,
  algorithm: 'ctr-finding/v2',
  anchorCodec: 'typescript-5.9.3/ast-v1',
};

function row(
  overrides: Partial<PostedFingerprintReceiptObservation> = {},
): PostedFingerprintReceiptObservation {
  return {
    receiptId: 'receipt-1',
    ...scope,
    fingerprint: 'fingerprint-old',
    placement: 'inline',
    outcome: 'confirmed',
    ...overrides,
  };
}

function batch(
  observations: readonly PostedFingerprintReceiptObservation[],
): PostedFingerprintReceiptBatch {
  return { ...scope, complete: true, observations };
}

it('captures each changing receipt field once before projecting', () => {
  let outcomeReads = 0;
  let fingerprintReads = 0;
  const unstable = {
    ...row(),
    get outcome() {
      outcomeReads += 1;
      return outcomeReads === 1 ? 'confirmed' : 'ambiguous';
    },
    get fingerprint() {
      fingerprintReads += 1;
      return fingerprintReads === 1 ? 'fingerprint-captured' : 'fingerprint-later';
    },
  } as PostedFingerprintReceiptObservation;

  const result = projectPostedFingerprintHistory(batch([unstable]));
  expect(result).toMatchObject({
    status: 'projected',
    history: { fingerprints: ['fingerprint-captured'] },
  });
  expect(outcomeReads).toBe(1);
  expect(fingerprintReads).toBe(1);
});

it('rejects a sparse observations array even though iteration skips its hole', () => {
  const observations = [row()];
  observations.length = 2;
  expect(projectPostedFingerprintHistory(batch(observations))).toEqual({
    status: 'blocked',
    reason: 'invalid',
  });
});

it('finds an ambiguous indexed row hidden by the array iterator', () => {
  const observations = [row(), row({ receiptId: 'uncertain', outcome: 'ambiguous' })];
  Object.defineProperty(observations, Symbol.iterator, {
    value: function* () {
      yield observations[0];
    },
  });
  expect(projectPostedFingerprintHistory(batch(observations))).toEqual({
    status: 'blocked',
    reason: 'ambiguous',
  });
});

it('rejects conflicting duplicate IDs and collapses identical receipt replay', () => {
  expect(projectPostedFingerprintHistory(batch([row(), row({ fingerprint: 'other' })]))).toEqual({
    status: 'blocked',
    reason: 'conflict',
  });
  expect(projectPostedFingerprintHistory(batch([row(), row()]))).toMatchObject({
    status: 'projected',
    history: { fingerprints: ['fingerprint-old'] },
  });
});
