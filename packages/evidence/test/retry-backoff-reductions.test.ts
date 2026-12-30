import { describe, expect, it } from 'vitest';
import {
  compareRetryBackoffReductions,
  RETRY_BACKOFF_REDUCTIONS_VERSION,
  type RetryBackoffReductionPolicy,
} from '../src/retry-backoff-reductions.js';

const beforeSource = { repository: 'repo', revision: 'base123', path: 'src/retry.ts', line: 12 };
const afterSource = { repository: 'repo', revision: 'head123', path: 'src/retry.ts', line: 18 };
const policy: RetryBackoffReductionPolicy = {
  identity: 'payment-submit',
  source: beforeSource,
  defaultsResolved: true,
  maxAttempts: 4,
  strategy: 'exponential',
  unit: 'ms',
  initialWait: 100,
  maximumBackoff: 1600,
};
const updated = (changes: Partial<RetryBackoffReductionPolicy> = {}) => ({
  ...policy,
  source: afterSource,
  ...changes,
});
const run = (
  before: unknown[] = [policy],
  after: unknown[] = [updated()],
  beforeComplete = true,
  afterComplete = true,
) =>
  compareRetryBackoffReductions({
    before: { complete: beforeComplete, policies: before as RetryBackoffReductionPolicy[] },
    after: { complete: afterComplete, policies: after as RetryBackoffReductionPolicy[] },
  });

describe('offline retry backoff reduction comparison', () => {
  it('reports a shorter initial wait and a reduced ceiling with separate values and sources', () => {
    const result = run([policy], [updated({ initialWait: 40, maximumBackoff: 800 })]);
    expect(result).toMatchObject({
      validatorVersion: RETRY_BACKOFF_REDUCTIONS_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'reduced-initial-wait',
          identity: policy.identity,
          beforeValue: 100,
          afterValue: 40,
          unit: 'ms',
          beforeSource,
          afterSource,
        },
        {
          code: 'reduced-maximum-backoff',
          identity: policy.identity,
          beforeValue: 1600,
          afterValue: 800,
          unit: 'ms',
          beforeSource,
          afterSource,
        },
      ],
    });
  });

  it('does not report longer or unchanged waits', () => {
    expect(
      run([policy], [updated({ initialWait: 200, maximumBackoff: 1600 })]).diagnostics,
    ).toEqual([]);
  });

  it('suppresses reductions when either policy cannot retry', () => {
    expect(
      run([policy], [updated({ maxAttempts: 1, initialWait: 0, maximumBackoff: 0 })]).diagnostics,
    ).toEqual([]);
    expect(run([{ ...policy, maxAttempts: 1 }], [updated({ initialWait: 0 })]).diagnostics).toEqual(
      [],
    );
  });

  it('leaves incomplete inventories and unresolved records inconclusive', () => {
    expect(run([policy], [updated({ initialWait: 20 })], false).diagnostics).toMatchObject([
      { code: 'inconclusive', reason: 'incomplete-inventory' },
    ]);
    expect(run([policy], [updated({ defaultsResolved: false })]).diagnostics).toMatchObject([
      { code: 'inconclusive', identity: policy.identity, reason: 'missing-evidence' },
    ]);
    expect(run([policy], []).diagnostics).toMatchObject([
      { code: 'inconclusive', identity: policy.identity, reason: 'missing-policy' },
    ]);
  });

  it('does not compare changed strategies or units without normalization', () => {
    for (const change of [{ strategy: 'linear' }, { unit: 'seconds' }])
      expect(run([policy], [updated({ ...change, initialWait: 10 })]).diagnostics).toMatchObject([
        { code: 'inconclusive', reason: 'incomparable-strategy' },
      ]);
  });

  it('treats ambiguous identities as inconclusive', () => {
    expect(run([policy, { ...policy, source: { ...beforeSource, line: 13 } }]).diagnostics).toEqual(
      [
        {
          code: 'inconclusive',
          reason: 'ambiguous-identity',
          evidenceLevel: 'static_tool',
          validatorVersion: RETRY_BACKOFF_REDUCTIONS_VERSION,
        },
      ],
    );
  });

  it('marks invalid ranges inconclusive and rejects malformed sources', () => {
    for (const invalid of [
      { initialWait: -1 },
      { maximumBackoff: 99 },
      { maxAttempts: 0 },
      { initialWait: 1.5 },
    ])
      expect(run([policy], [updated(invalid)]).diagnostics).toMatchObject([
        { code: 'inconclusive', reason: 'invalid-range' },
      ]);
    expect(() =>
      run([policy], [updated({ source: { ...afterSource, path: '../private' } })]),
    ).toThrow('invalid normalized input');
    for (const source of [
      { path: afterSource.path, line: afterSource.line, revision: afterSource.revision },
      { path: afterSource.path, line: afterSource.line, repository: afterSource.repository },
    ])
      expect(() => run([policy], [updated({ source: source as never })])).toThrow(
        'invalid normalized input',
      );
  });

  it('treats null comparison fields as missing evidence', () => {
    for (const change of [{ strategy: null }, { unit: null }]) {
      expect(run([policy], [updated(change as never)]).diagnostics).toMatchObject([
        { code: 'inconclusive', identity: policy.identity, reason: 'missing-evidence' },
      ]);
    }
  });

  it('does not mutate inputs and rejects oversized inventories', () => {
    const input = {
      before: { complete: true, policies: [policy] },
      after: { complete: true, policies: [updated()] },
    };
    const snapshot = structuredClone(input);
    expect(compareRetryBackoffReductions(input)).toEqual(compareRetryBackoffReductions(input));
    expect(input).toEqual(snapshot);
    expect(() => run(Array(1001).fill(policy))).toThrow('invalid normalized input');
  });
});
