import { describe, expect, it } from 'vitest';
import { RETRY_POLICY_VALIDATOR_VERSION } from '../src/retry-policy-validation.js';
import {
  analyzeRetryTaxonomyOverlap,
  RETRY_TAXONOMY_OVERLAP_VERSION,
  type RetryErrorGroupMembership,
  type RetryPrecedenceRule,
  type RetryTaxonomyOverlapInput,
  type RetryTaxonomyRule,
} from '../src/retry-taxonomy-overlap.js';

const sourceA = { repository: 'repo', revision: 'rev1', path: 'src/retry.ts', line: 10 };
const sourceB = { repository: 'repo', revision: 'rev1', path: 'src/errors.ts', line: 24 };
const sourceC = { repository: 'repo', revision: 'rev1', path: 'src/groups.ts', line: 5 };
const sourceD = { repository: 'repo', revision: 'rev1', path: 'src/precedence.ts', line: 12 };

const run = (input: RetryTaxonomyOverlapInput) => analyzeRetryTaxonomyOverlap(input);

describe('retry taxonomy overlap analysis', () => {
  it('detects contradictory concrete classifications for one operation and explains both sources once', () => {
    const rules: RetryTaxonomyRule[] = [
      {
        source: sourceB,
        operation: 'charge',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'terminal',
      },
      {
        source: sourceA,
        operation: 'charge',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'retryable',
      },
    ];
    const result = run({ rules, groups: [] });
    expect(result).toEqual({
      version: RETRY_TAXONOMY_OVERLAP_VERSION,
      validatorVersion: RETRY_POLICY_VALIDATOR_VERSION,
      evidenceLevel: 'static_tool',
      status: 'complete',
      diagnostics: [
        {
          code: 'conflicting-classification',
          evidenceLevel: 'static_tool',
          version: RETRY_TAXONOMY_OVERLAP_VERSION,
          validatorVersion: RETRY_POLICY_VALIDATOR_VERSION,
          operation: 'charge',
          error: 'TIMEOUT',
          sources: [sourceB, sourceA],
        },
      ],
    });
  });

  it('ignores repeated equivalent classifications across rules and overlapping groups', () => {
    const groups: RetryErrorGroupMembership[] = [
      { source: sourceC, group: 'NETWORK', members: ['TIMEOUT', 'RESET'] },
      { source: sourceC, group: 'TRANSIENT', members: ['TIMEOUT'] },
    ];
    const rules: RetryTaxonomyRule[] = [
      {
        source: sourceA,
        operation: 'fetch',
        target: { type: 'group', name: 'NETWORK' },
        kind: 'retryable',
      },
      {
        source: sourceB,
        operation: 'fetch',
        target: { type: 'group', name: 'TRANSIENT' },
        kind: 'retryable',
      },
      {
        source: sourceD,
        operation: 'fetch',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'retryable',
      },
    ];
    const result = run({ rules, groups });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('does not conflict when different operations share the same error code', () => {
    const rules: RetryTaxonomyRule[] = [
      {
        source: sourceA,
        operation: 'read',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'retryable',
      },
      {
        source: sourceB,
        operation: 'write',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'terminal',
      },
    ];
    const result = run({ rules, groups: [] });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('does not join rules, groups, or precedence across different repositories or revisions', () => {
    const otherRev = { ...sourceB, revision: 'rev2' };
    const otherRepo = { ...sourceB, repository: 'other' };
    const rules: RetryTaxonomyRule[] = [
      {
        source: sourceA,
        operation: 'charge',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'retryable',
      },
      {
        source: otherRev,
        operation: 'charge',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'terminal',
      },
      {
        source: otherRepo,
        operation: 'charge',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'terminal',
      },
    ];
    const result = run({ rules, groups: [] });
    expect(result.diagnostics).toEqual([]);

    const scopedGroup: RetryTaxonomyOverlapInput = {
      rules: [
        {
          source: sourceA,
          operation: 'charge',
          target: { type: 'group', name: 'TRANSIENT' },
          kind: 'retryable',
        },
      ],
      groups: [{ source: otherRev, group: 'TRANSIENT', members: ['TIMEOUT'] }],
    };
    const groupResult = run(scopedGroup);
    expect(groupResult.status).toBe('inconclusive');
    expect(groupResult.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unknown',
        operation: 'charge',
        group: 'TRANSIENT',
        reason: 'unknown-group-membership',
        sources: [sourceA],
      }),
    ]);
  });

  it('expands overlapping groups and emits one diagnostic per common conflicting error', () => {
    const groups: RetryErrorGroupMembership[] = [
      { source: sourceC, group: 'TRANSIENT', members: ['TIMEOUT', 'RATE_LIMIT'] },
      { source: sourceC, group: 'NON_IDEMPOTENT', members: ['TIMEOUT', 'AUTH_FAILED'] },
    ];
    const rules: RetryTaxonomyRule[] = [
      {
        source: sourceA,
        operation: 'charge',
        target: { type: 'group', name: 'TRANSIENT' },
        kind: 'retryable',
      },
      {
        source: sourceB,
        operation: 'charge',
        target: { type: 'group', name: 'NON_IDEMPOTENT' },
        kind: 'terminal',
      },
      {
        source: sourceD,
        operation: 'charge',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'terminal',
      },
    ];
    const result = run({ rules, groups });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'conflicting-classification',
      operation: 'charge',
      error: 'TIMEOUT',
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_POLICY_VALIDATOR_VERSION,
      sources: [sourceB, sourceA],
    });
  });

  it('suppresses conflict when an explicit scoped precedence rule resolves the common error', () => {
    const groups: RetryErrorGroupMembership[] = [
      { source: sourceC, group: 'TRANSIENT', members: ['TIMEOUT', 'RATE_LIMIT'] },
      { source: sourceC, group: 'FATAL', members: ['TIMEOUT', 'RATE_LIMIT'] },
    ];
    const rules: RetryTaxonomyRule[] = [
      {
        source: sourceA,
        operation: 'charge',
        target: { type: 'group', name: 'TRANSIENT' },
        kind: 'retryable',
      },
      {
        source: sourceB,
        operation: 'charge',
        target: { type: 'group', name: 'FATAL' },
        kind: 'terminal',
      },
    ];
    const precedence: RetryPrecedenceRule[] = [
      { source: sourceD, operation: 'charge', error: 'TIMEOUT', winner: 'terminal' },
    ];
    const result = run({ rules, groups, precedence });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'conflicting-classification',
      operation: 'charge',
      error: 'RATE_LIMIT',
    });
  });

  it('does not guess precedence when explicit precedence rules contradict each other', () => {
    const rules: RetryTaxonomyRule[] = [
      {
        source: sourceA,
        operation: 'charge',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'retryable',
      },
      {
        source: sourceB,
        operation: 'charge',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'terminal',
      },
    ];
    const precedence: RetryPrecedenceRule[] = [
      { source: sourceC, operation: 'charge', error: 'TIMEOUT', winner: 'retryable' },
      { source: sourceD, operation: 'charge', error: 'TIMEOUT', winner: 'terminal' },
    ];
    const result = run({ rules, groups: [], precedence });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'conflicting-classification',
      'unknown',
    ]);
    expect(result.diagnostics[1]).toMatchObject({
      code: 'unknown',
      operation: 'charge',
      error: 'TIMEOUT',
      reason: 'ambiguous-precedence',
      sources: [sourceC, sourceD],
    });
  });

  it('reports unknown membership and partial inputs without guessing', () => {
    const rules: RetryTaxonomyRule[] = [
      {
        source: sourceA,
        operation: 'charge',
        target: { type: 'group', name: 'MISSING' },
        kind: 'retryable',
      },
      {
        source: sourceB,
        operation: 'charge',
        target: { type: 'group', name: 'PARTIAL' },
        kind: 'terminal',
      },
      { operation: 'charge', target: { type: 'error', name: 'TIMEOUT' }, kind: 'retryable' },
      { source: sourceA, target: { type: 'error', name: 'TIMEOUT' }, kind: 'retryable' },
      { source: sourceA, operation: 'charge', kind: 'retryable' },
      { source: sourceA, operation: 'charge', target: { type: 'error', name: 'TIMEOUT' } },
      {
        source: sourceA,
        operation: 'charge',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'unknown',
      },
    ];
    const groups: RetryErrorGroupMembership[] = [{ source: sourceC, group: 'PARTIAL' }];
    const result = run({ rules, groups });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.every((d) => d.code === 'unknown')).toBe(true);
    expect(result.diagnostics.map((d) => d.reason)).toEqual([
      'missing-operation',
      'missing-target',
      'unknown-group-membership',
      'unknown-group-membership',
      'missing-kind',
      'missing-source',
      'unknown-kind',
    ]);
  });

  it('ignores precedence rules without source coordinates and marks them unknown', () => {
    const rules: RetryTaxonomyRule[] = [
      {
        source: sourceA,
        operation: 'charge',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'retryable',
      },
      {
        source: sourceB,
        operation: 'charge',
        target: { type: 'error', name: 'TIMEOUT' },
        kind: 'terminal',
      },
    ];
    const precedence: RetryPrecedenceRule[] = [
      { operation: 'charge', error: 'TIMEOUT', winner: 'terminal' },
    ];
    const result = run({ rules, groups: [], precedence });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'conflicting-classification',
      'unknown',
    ]);
    expect(result.diagnostics[1]).toMatchObject({
      code: 'unknown',
      operation: 'charge',
      error: 'TIMEOUT',
      reason: 'missing-source',
      sources: [],
    });
  });

  it('produces deterministic output independent of input ordering and leaves inputs unchanged', () => {
    const first: RetryTaxonomyOverlapInput = {
      rules: [
        {
          source: sourceA,
          operation: 'charge',
          target: { type: 'error', name: 'TIMEOUT' },
          kind: 'retryable',
        },
        {
          source: sourceB,
          operation: 'charge',
          target: { type: 'error', name: 'TIMEOUT' },
          kind: 'terminal',
        },
        {
          source: sourceA,
          operation: 'refund',
          target: { type: 'error', name: 'RESET' },
          kind: 'retryable',
        },
        {
          source: sourceB,
          operation: 'refund',
          target: { type: 'error', name: 'RESET' },
          kind: 'terminal',
        },
      ],
      groups: [],
    };
    const second: RetryTaxonomyOverlapInput = {
      rules: [...first.rules].reverse(),
      groups: [],
    };
    const before = structuredClone(first);
    expect(run(first)).toEqual(run(second));
    expect(first).toEqual(before);
  });

  it('rejects malformed, unbounded, and extra-field leakage in inputs', () => {
    expect(() => run(null as never)).toThrow('invalid normalized input');
    expect(() => run({ rules: new Array(1), groups: [] } as never)).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run({
        rules: Array.from({ length: 1001 }, () => ({
          source: sourceA,
          operation: 'op',
          target: { type: 'error', name: 'TIMEOUT' },
          kind: 'retryable',
        })),
        groups: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        rules: [
          {
            source: sourceA,
            operation: 'op',
            target: { type: 'error', name: 'raw secret error message' },
            kind: 'retryable',
          },
        ],
        groups: [],
      }),
    ).toThrow('invalid normalized input');

    // Oversized expanded classification count
    const bigGroup: RetryErrorGroupMembership = {
      source: sourceC,
      group: 'BIG',
      members: Array.from({ length: 600 }, (_, i) => `ERR_${i}`),
    };
    expect(() =>
      run({
        rules: [
          {
            source: sourceA,
            operation: 'op',
            target: { type: 'group', name: 'BIG' },
            kind: 'retryable',
          },
          {
            source: sourceB,
            operation: 'op',
            target: { type: 'group', name: 'BIG' },
            kind: 'terminal',
          },
        ],
        groups: [bigGroup],
      }),
    ).toThrow('invalid normalized input');

    // Does not echo extra source fields
    const result = run({
      rules: [
        {
          source: { ...sourceA, message: 'private detail' } as never,
          operation: 'charge',
          target: { type: 'error', name: 'TIMEOUT' },
          kind: 'retryable',
        },
        {
          source: sourceB,
          operation: 'charge',
          target: { type: 'error', name: 'TIMEOUT' },
          kind: 'terminal',
        },
      ],
      groups: [],
    });
    expect(JSON.stringify(result)).not.toContain('private detail');
  });
});
