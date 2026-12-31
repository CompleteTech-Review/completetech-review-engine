import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessRetrySharedQuotaFit,
  type RetrySharedQuotaInput,
} from '../src/retry-shared-quota-fit.js';

type Source = { repository: string; revision: string; path: string; line: number };
type MemberLabel = { id: string; source: Source; additionalAttempts?: number };
type GroupLabel = {
  groupId: string;
  status: 'fits' | 'exceeds' | 'unknown';
  reason?: string;
  additionalAttempts?: number;
  members: MemberLabel[];
};
type Case = RetrySharedQuotaInput & {
  id: string;
  expected: GroupLabel[];
  confirmedExcesses: string[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/shared-retry-allowance-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const key = (value: string) => value;
function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const value of actual) {
    const index = unmatched.indexOf(value);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

function normalizedActual(input: RetrySharedQuotaInput) {
  return assessRetrySharedQuotaFit(input)
    .checks.map(({ groupId, status, reason, additionalAttempts, operations }) => ({
      groupId,
      status,
      ...(reason ? { reason } : {}),
      ...(additionalAttempts === undefined ? {} : { additionalAttempts }),
      members: operations
        .map(({ id, source, additionalAttempts: memberAttempts }) => ({
          id,
          source,
          ...(memberAttempts === undefined ? {} : { additionalAttempts: memberAttempts }),
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    }))
    .sort((a, b) => a.groupId.localeCompare(b.groupId));
}

describe('shared retry allowance corpus v1', () => {
  it('matches independent group, member and source labels; scores definite excesses and reports unknown reasons', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'exact-shared-fit',
        'incompatible-window',
        'members-exceed-only-together',
        'mismatched-membership',
        'missing-call-bound',
        'single-attempt-no-retries',
        'unsafe-product',
        'zero-original-calls',
      ].sort(),
    );

    const expectedExcesses: string[] = [];
    const observedExcesses: string[] = [];
    const unknownReasons: Record<string, number> = {};
    for (const item of corpus.cases) {
      const actual = normalizedActual(item);
      expect(actual, item.id).toEqual(
        item.expected
          .map((group) => ({
            ...group,
            members: [...group.members].sort((a, b) => a.id.localeCompare(b.id)),
          }))
          .sort((a, b) => a.groupId.localeCompare(b.groupId)),
      );
      for (const group of actual) {
        if (group.status === 'unknown') {
          const reason = group.reason ?? 'unlabeled';
          unknownReasons[reason] = (unknownReasons[reason] ?? 0) + 1;
        }
      }
      expectedExcesses.push(...item.confirmedExcesses.map(key));
      observedExcesses.push(
        ...actual.filter(({ status }) => status === 'exceeds').map(({ groupId }) => groupId),
      );

      const shuffled: RetrySharedQuotaInput = {
        groups: item.groups
          .map((group) => ({
            ...group,
            memberOperationIds: [...group.memberOperationIds].reverse(),
          }))
          .reverse(),
        operations: [...item.operations].reverse(),
      };
      expect(normalizedActual(shuffled), `${item.id}: shuffled order`).toEqual(actual);
    }

    expect(unknownReasons).toEqual({
      'incompatible-window': 1,
      'membership-mismatch': 1,
      'missing-evidence': 1,
      'unsafe-arithmetic': 1,
    });
    expect(score(expectedExcesses, observedExcesses)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(expectedExcesses, ['deliberately-wrong-label'])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    console.info('Shared retry allowance confirmed-excess scores', {
      ...score(expectedExcesses, observedExcesses),
      unknownReasons,
    });
  });
});
