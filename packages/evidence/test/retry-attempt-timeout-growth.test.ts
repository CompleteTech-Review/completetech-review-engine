import { describe, expect, it } from 'vitest';
import { compareRetryAttemptTimeoutGrowth } from '../src/retry-attempt-timeout-growth.js';

const policy = (revision: string, patch: Record<string, unknown> = {}) => ({
  policyId: 'http-retry',
  operationId: 'fetch-user',
  source: { repository: 'acme.service', revision, path: 'src/client.ts', line: 14 },
  perAttemptTimeout: { value: 2, unit: 's' },
  totalAttempts: 3,
  retryDelayBoundsMs: [{ max: 5 }, { max: 5 }],
  deadlineMs: 6_010,
  ...patch,
});
const snapshots = (
  beforePatch: Record<string, unknown> = {},
  afterPatch: Record<string, unknown> = {},
) => ({
  before: {
    repository: 'acme.service',
    revision: 'base1',
    complete: true,
    policies: [policy('base1', beforePatch)],
  },
  after: {
    repository: 'acme.service',
    revision: 'head1',
    complete: true,
    policies: [policy('head1', afterPatch)],
  },
});
const compare = (values: ReturnType<typeof snapshots>) =>
  compareRetryAttemptTimeoutGrowth(
    values as Parameters<typeof compareRetryAttemptTimeoutGrowth>[0],
  );

describe('retry attempt timeout growth', () => {
  it('detects timeout growth after safe unit conversion and reuses the envelope checker', () => {
    const result = compare(snapshots({}, { perAttemptTimeout: { value: 2_001, unit: 'ms' } }));
    expect(result.diagnostics[0]).toMatchObject({
      status: 'increased',
      beforeTimeoutMs: 2_000,
      afterTimeoutMs: 2_001,
      source: { revision: 'head1', path: 'src/client.ts', line: 14 },
      deadlineCheck: { status: 'exceeds', worstCaseMs: 6_013, deadlineMs: 6_010 },
    });
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('treats equality as unchanged and shorter timeouts as safe', () => {
    expect(
      compare(snapshots({}, { perAttemptTimeout: { value: 2_000, unit: 'ms' } })).diagnostics,
    ).toEqual([]);
    expect(
      compare(snapshots({}, { perAttemptTimeout: { value: 1, unit: 's' } })).diagnostics,
    ).toEqual([]);
  });

  it('reports removal of a finite timeout separately from missing and overflowing evidence', () => {
    expect(compare(snapshots({}, { perAttemptTimeout: null })).diagnostics[0]).toMatchObject({
      status: 'unbounded',
      beforeTimeoutMs: 2_000,
      afterTimeoutMs: null,
    });
    expect(compare(snapshots({}, { perAttemptTimeout: undefined })).diagnostics[0]).toMatchObject({
      status: 'inconclusive',
    });
    expect(
      compare(snapshots({}, { perAttemptTimeout: { value: Number.MAX_SAFE_INTEGER, unit: 's' } }))
        .diagnostics[0],
    ).toMatchObject({ status: 'inconclusive' });
  });

  it('keeps missing delays out of the deadline assessment', () => {
    const result = compare(
      snapshots({}, { perAttemptTimeout: { value: 3, unit: 's' }, retryDelayBoundsMs: undefined }),
    );
    expect(result.diagnostics[0]?.status).toBe('increased');
    expect(result.diagnostics[0]?.deadlineCheck).toBeUndefined();
  });

  it('preserves independent timeout increases when a delay maximum is missing', () => {
    const values = snapshots({}, { perAttemptTimeout: { value: 3, unit: 's' } });
    values.before.policies.push(policy('base1', { operationId: 'other' }));
    values.after.policies.push(
      policy('head1', {
        operationId: 'other',
        perAttemptTimeout: { value: 3, unit: 's' },
        retryDelayBoundsMs: [{}, { max: 5 }],
      }),
    );
    expect(compare(values).diagnostics).toMatchObject([
      { operationId: 'fetch-user', status: 'increased', deadlineCheck: { status: 'exceeds' } },
      {
        operationId: 'other',
        status: 'increased',
        deadlineCheck: { status: 'unknown', reason: 'missing-evidence' },
      },
    ]);
    values.after.policies[1]!.retryDelayBoundsMs = [{ max: -1 }];
    expect(() => compare(values)).toThrow('invalid normalized input');
  });

  it('rejects repository identities the envelope checker cannot assess', () => {
    const values = snapshots({}, { perAttemptTimeout: { value: 2_001, unit: 'ms' } });
    values.before.repository = 'acme/service';
    values.after.repository = 'acme/service';
    values.before.policies[0]!.source.repository = 'acme/service';
    values.after.policies[0]!.source.repository = 'acme/service';
    expect(() => compare(values)).toThrow('invalid normalized input');
  });

  it('uses both policy and operation identities and rejects duplicate identities', () => {
    const values = snapshots();
    values.after.policies.push(policy('head1', { operationId: 'other' }));
    expect(compare(values).diagnostics).toMatchObject([
      { operationId: 'other', status: 'inconclusive' },
    ]);
    expect(() =>
      compare({
        ...values,
        after: { ...values.after, policies: [policy('head1'), policy('head1')] },
      }),
    ).toThrow('invalid normalized input');
  });

  it('does not claim growth from incomplete snapshots', () => {
    const values = snapshots({}, { perAttemptTimeout: { value: 3, unit: 's' } });
    values.before.complete = false;
    expect(compare(values).diagnostics[0]?.status).toBe('inconclusive');
  });
});
