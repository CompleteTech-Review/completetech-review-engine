import { describe, expect, it } from 'vitest';
import {
  assessRetryDeduplicationWindows,
  RETRY_DEDUPLICATION_WINDOW_VERSION,
  type RetryDeduplicationInput,
} from '../src/retry-deduplication-window.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const base: RetryDeduplicationInput = {
  policies: [
    {
      operationId: 'charge',
      idempotencyKey: 'stable-key',
      source,
      retryStartOffsetsMs: [
        { min: 10, max: 10 },
        { min: 25, max: 25 },
      ],
    },
  ],
  guarantees: [
    {
      operationId: 'charge',
      idempotencyKey: 'stable-key',
      source: { ...source, path: 'src/dedupe.ts', line: 8 },
      retentionMs: 25,
      expiryBoundary: 'inclusive',
    },
  ],
};
const run = (input: unknown) => assessRetryDeduplicationWindows(input as RetryDeduplicationInput);

describe('retry deduplication windows', () => {
  it('accepts equality at both explicit expiry boundary conventions', () => {
    expect(run(base).checks[0]).toMatchObject({ status: 'protected' });
    expect(
      run({
        ...base,
        guarantees: [{ ...base.guarantees[0]!, expiryBoundary: 'exclusive' }],
      }).checks[0],
    ).toMatchObject({
      status: 'crosses',
      firstUnprotectedRetry: { retryNumber: 2, offsetMs: { min: 25, max: 25 } },
    });
  });

  it('handles one attempt and reports the earliest definite crossing after sorting offsets', () => {
    expect(
      run({ ...base, policies: [{ ...base.policies[0]!, retryStartOffsetsMs: [] }] }).checks[0],
    ).toMatchObject({ status: 'protected', retryCount: 0 });
    expect(
      run({
        ...base,
        policies: [
          {
            ...base.policies[0]!,
            retryStartOffsetsMs: [
              { min: 50, max: 50 },
              { min: 20, max: 20 },
            ],
          },
        ],
      }).checks[0],
    ).toMatchObject({
      status: 'crosses',
      firstUnprotectedRetry: { retryNumber: 2, offsetMs: { min: 50, max: 50 } },
    });
  });

  it('separates jitter that may cross from a definite crossing', () => {
    expect(
      run({
        ...base,
        policies: [{ ...base.policies[0]!, retryStartOffsetsMs: [{ min: 20, max: 30 }] }],
      }).checks[0],
    ).toMatchObject({
      status: 'uncertain',
      uncertainRetries: [1],
    });
    expect(
      run({
        ...base,
        policies: [
          {
            ...base.policies[0]!,
            retryStartOffsetsMs: [
              { min: 20, max: 30 },
              { min: 30, max: 40 },
            ],
          },
        ],
      }).checks[0],
    ).toMatchObject({
      status: 'crosses',
      uncertainRetries: [1],
      firstUnprotectedRetry: { retryNumber: 2, offsetMs: { min: 30, max: 40 } },
    });
  });

  it('keeps unknown retention and mismatched operation evidence unknown', () => {
    expect(
      run({ ...base, guarantees: [{ ...base.guarantees[0]!, retentionMs: undefined }] }).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'missing-evidence' });
    expect(
      run({ ...base, guarantees: [{ ...base.guarantees[0]!, operationId: 'refund' }] }).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'operation-mismatch' });
  });

  it('requires matching repository and revision and rejects unsafe arithmetic', () => {
    expect(
      run({
        ...base,
        guarantees: [{ ...base.guarantees[0]!, source: { ...source, revision: 'other' } }],
      }).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'identity-mismatch' });
    expect(
      run({
        ...base,
        policies: [
          {
            ...base.policies[0]!,
            retryStartOffsetsMs: [{ min: Number.MAX_SAFE_INTEGER + 1, max: 5 }],
          },
        ],
      }),
    ).toMatchObject({ checks: [{ status: 'unknown', reason: 'invalid-schedule' }] });
    expect(
      run({
        ...base,
        policies: [
          {
            ...base.policies[0]!,
            retryStartOffsetsMs: [{ min: Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }],
          },
        ],
        guarantees: [{ ...base.guarantees[0]!, retentionMs: 0 }],
      }).checks[0],
    ).toMatchObject({ status: 'crosses' });
  });

  it('rejects malformed and oversized normalized input and emits static evidence', () => {
    expect(() => run({ ...base, policies: Array(1001).fill(base.policies[0]) })).toThrow(
      'invalid normalized input',
    );
    expect(run(base)).toMatchObject({
      validatorVersion: RETRY_DEDUPLICATION_WINDOW_VERSION,
      checks: [
        { evidenceLevel: 'static_tool', validatorVersion: RETRY_DEDUPLICATION_WINDOW_VERSION },
      ],
    });
  });
});
