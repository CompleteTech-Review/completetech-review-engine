import { describe, expect, it } from 'vitest';
import {
  validateRetryPolicies,
  RETRY_POLICY_VALIDATOR_VERSION,
} from '../src/retry-policy-validation.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/policy.ts', line: 4 };
const taxonomySource = { ...source, path: 'src/errors.ts', line: 8 };
const policy = {
  source,
  maxAttempts: 3,
  backoff: { initialMs: 100, maxMs: 1000 },
  retryOn: ['TIMEOUT'],
};
const classification = { source: taxonomySource, error: 'TIMEOUT', kind: 'retryable' as const };
const run = (policies: unknown[], classifications: unknown[]) =>
  validateRetryPolicies({ policies, classifications } as never);

describe('offline retry policy validation', () => {
  it('accepts a complete valid policy and supplies a trusted version', () => {
    expect(run([policy], [classification])).toEqual({
      validatorVersion: RETRY_POLICY_VALIDATOR_VERSION,
      diagnostics: [],
    });
  });
  it('identifies conflicting classifications and terminal retries with both sources', () => {
    const terminal = { ...classification, kind: 'terminal' };
    const diagnostics = run([policy], [classification, terminal]).diagnostics;
    expect(diagnostics.map((d) => d.code)).toContain('conflicting-classification');
    expect(diagnostics.map((d) => d.code)).toContain('terminal-retry');
    expect(diagnostics.find((d) => d.code === 'terminal-retry')).toMatchObject({
      sources: [source, taxonomySource],
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_POLICY_VALIDATOR_VERSION,
    });
  });
  it('reports invalid attempt limits and invalid or inconsistent durations', () => {
    for (const maxAttempts of [0, -1, null, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        run([{ ...policy, maxAttempts }], [classification]).diagnostics.map((d) => d.code),
      ).toContain('invalid-attempt-limit');
    }
    for (const initialMs of [-1, NaN, Infinity, '1s', 0.5]) {
      expect(
        run([{ ...policy, backoff: { initialMs, maxMs: 100 } }], [classification]).diagnostics.map(
          (d) => d.code,
        ),
      ).toContain('invalid-backoff');
    }
    expect(
      run(
        [{ ...policy, backoff: { initialMs: 101, maxMs: 100 } }],
        [classification],
      ).diagnostics.map((d) => d.code),
    ).toContain('inconsistent-backoff');
  });
  it('treats absent fields, classifications and source information as unknown', () => {
    for (const input of [
      { ...policy, maxAttempts: undefined },
      { ...policy, backoff: undefined },
      { ...policy, retryOn: undefined },
      { ...policy, source: undefined },
    ])
      expect(run([input], [classification]).diagnostics.map((d) => d.code)).toContain('unknown');
    expect(run([policy], []).diagnostics.map((d) => d.code)).toContain('unknown');
    expect(
      run([policy], [{ ...classification, source: undefined }]).diagnostics.map((d) => d.code),
    ).toContain('unknown');
  });
  it('keeps explicit unknown classifications and partial backoff bounds unknown', () => {
    expect(
      run([policy], [{ ...classification, kind: 'unknown' }]).diagnostics.map((d) => d.code),
    ).toContain('unknown');
    expect(
      run([{ ...policy, backoff: { initialMs: 10 } }], [classification]).diagnostics.map(
        (d) => d.code,
      ),
    ).toContain('unknown');
    expect(
      run(
        [{ ...policy, backoff: { initialMs: 10, maxMs: 'bad' } }],
        [classification],
      ).diagnostics.map((d) => d.code),
    ).toContain('invalid-backoff');
  });
  it('does not join classifications from a different repository or revision', () => {
    for (const different of [{ repository: 'other' }, { revision: 'other' }]) {
      const result = run(
        [policy],
        [{ ...classification, source: { ...taxonomySource, ...different }, kind: 'terminal' }],
      );
      expect(result.diagnostics.map((d) => d.code)).toContain('unknown');
      expect(result.diagnostics.map((d) => d.code)).not.toContain('terminal-retry');
    }
  });
  it('does not copy raw error messages or accept malformed and oversized records', () => {
    const raw = 'secret error message with spaces';
    expect(() => run([{ ...policy, retryOn: [raw] }], [classification])).toThrow();
    expect(() => run([policy], [{ ...classification, error: raw }])).toThrow();
    expect(() => run(Array(1001).fill(policy), [])).toThrow();
    expect(() => run([{ ...policy, retryOn: Array(1001).fill('TIMEOUT') }], [])).toThrow();
  });
  it('rejects nested policy batches', () => {
    expect(() => run([[{ maxAttempts: 0 }]], [])).toThrow('invalid normalized input');
  });
  it('rejects sparse retry lists', () => {
    expect(() => run([{ ...policy, retryOn: new Array<string>(1) }], [classification])).toThrow(
      'invalid normalized input',
    );
  });
  it('bounds aggregate entries and does not echo extra source fields', () => {
    expect(() =>
      run(
        [
          { ...policy, retryOn: Array(501).fill('TIMEOUT') },
          { ...policy, retryOn: Array(500).fill('TIMEOUT') },
        ],
        [],
      ),
    ).toThrow();
    const result = run(
      [{ ...policy, maxAttempts: 0, source: { ...source, message: 'private message' } }],
      [classification],
    );
    expect(JSON.stringify(result)).not.toContain('private message');
  });
  it('is deterministic and leaves supplied records unchanged', () => {
    const input = { policies: [policy], classifications: [classification] };
    const before = structuredClone(input);
    expect(validateRetryPolicies(input)).toEqual(validateRetryPolicies(input));
    expect(input).toEqual(before);
  });
});
