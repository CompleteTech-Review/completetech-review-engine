import { describe, expect, it } from 'vitest';
import { assessRetryCancellationContract } from '../src/retry-cancellation-contract.js';

const source = (path: string, line: number) => ({
  repository: 'repo',
  revision: 'head',
  path,
  line,
});
const rule = (
  operation: string,
  className: string | null,
  action: 'retry' | 'exclude',
  line: number,
) => ({ operation, className, action, source: source('src/retry.ts', line) });
const classification = (operation: string, className: string, line: number) => ({
  operation,
  className,
  kind: 'cancellation' as const,
  source: source('src/errors.ts', line),
});
const assess = (rules: unknown[], classifications: unknown[], maxAttempts = 3) =>
  assessRetryCancellationContract({
    repository: 'repo',
    revision: 'head',
    complete: true,
    maxAttempts,
    rules,
    classifications,
  } as never);

const finding = (status: string, operation: string, className: string) => ({
  status,
  operation,
  className,
  evidenceLevel: 'static_tool',
  validatorVersion: '1.0.0',
});

describe('retry cancellation contract', () => {
  it('lets an exact exclusion take precedence over a retry default', () => {
    const result = assess(
      [rule('fetch', null, 'retry', 3), rule('fetch', 'ABORTED', 'exclude', 7)],
      [classification('fetch', 'ABORTED', 11)],
    );
    expect(result.checks).toEqual([
      {
        ...finding('no-retry', 'fetch', 'ABORTED'),
        rule: expect.objectContaining({
          className: 'ABORTED',
          action: 'exclude',
          source: source('src/retry.ts', 7),
        }),
        classificationSource: source('src/errors.ts', 11),
      },
    ]);
  });

  it('reports a retry default when the exact exclusion has been removed', () => {
    const result = assess(
      [rule('fetch', null, 'retry', 3)],
      [classification('fetch', 'ABORTED', 11)],
    );
    expect(result.checks[0]).toMatchObject({
      ...finding('retry-possible', 'fetch', 'ABORTED'),
      rule: { className: null, action: 'retry', source: source('src/retry.ts', 3) },
      classificationSource: source('src/errors.ts', 11),
    });
  });

  it('does not treat terminal timeouts as cancellation classes', () => {
    const result = assess(
      [rule('fetch', null, 'retry', 3)],
      [{ ...classification('fetch', 'TIMEOUT', 11), kind: 'terminal' }],
    );
    expect(result.checks).toEqual([]);
  });

  it('reports one attempt as unable to retry even with a matching retry rule', () => {
    expect(
      assess([rule('fetch', 'ABORTED', 'retry', 3)], [classification('fetch', 'ABORTED', 11)], 1)
        .checks[0],
    ).toMatchObject({
      ...finding('no-retry', 'fetch', 'ABORTED'),
      reason: 'single-attempt-policy',
      rule: { source: source('src/retry.ts', 3) },
    });
  });

  it('marks conflicting rules or classifications unknown', () => {
    const conflictingRules = assess(
      [rule('fetch', 'ABORTED', 'retry', 3), rule('fetch', 'ABORTED', 'exclude', 4)],
      [classification('fetch', 'ABORTED', 11)],
    );
    expect(conflictingRules.checks[0]).toMatchObject(finding('unknown', 'fetch', 'ABORTED'));
    const conflictingClasses = assess(
      [rule('fetch', null, 'retry', 3)],
      [
        classification('fetch', 'ABORTED', 11),
        { ...classification('fetch', 'ABORTED', 12), kind: 'unknown' },
      ],
    );
    expect(conflictingClasses.checks[0]).toMatchObject(finding('unknown', 'fetch', 'ABORTED'));
    const terminalConflict = assess(
      [rule('fetch', null, 'retry', 3)],
      [
        classification('fetch', 'ABORTED', 11),
        { ...classification('fetch', 'ABORTED', 12), kind: 'terminal' },
      ],
    );
    expect(terminalConflict.checks[0]).toMatchObject(finding('unknown', 'fetch', 'ABORTED'));
  });

  it('scopes identical class names to their operation', () => {
    const result = assess(
      [rule('fetch', null, 'retry', 3), rule('upload', 'ABORTED', 'exclude', 5)],
      [classification('fetch', 'ABORTED', 11), classification('upload', 'ABORTED', 12)],
    );
    expect(result.checks.map(({ operation, status }) => [operation, status])).toEqual([
      ['fetch', 'retry-possible'],
      ['upload', 'no-retry'],
    ]);
  });

  it('marks absent rules, unresolved catch-alls, and missing source locations unknown', () => {
    expect(assess([], [classification('fetch', 'ABORTED', 11)]).checks[0]).toMatchObject(
      finding('unknown', 'fetch', 'ABORTED'),
    );
    expect(
      assess(
        [{ ...rule('fetch', null, 'retry', 3), resolved: false }],
        [classification('fetch', 'ABORTED', 11)],
      ).checks[0],
    ).toMatchObject(finding('unknown', 'fetch', 'ABORTED'));
    expect(
      assess(
        [rule('fetch', null, 'retry', 3)],
        [{ ...classification('fetch', 'ABORTED', 11), source: undefined }],
      ).checks[0],
    ).toMatchObject(finding('unknown', 'fetch', 'ABORTED'));
  });

  it('is deterministic, versioned, bounded, and does not mutate or echo extra input', () => {
    const input = {
      repository: 'repo',
      revision: 'head',
      complete: true as const,
      maxAttempts: 3,
      rules: [rule('fetch', null, 'retry', 3)],
      classifications: [{ ...classification('fetch', 'ABORTED', 11), secret: 'do not copy' }],
    };
    const copy = structuredClone(input);
    const result = assessRetryCancellationContract(input);
    expect(result).toEqual(assessRetryCancellationContract(input));
    expect(result.validatorVersion).toBe('1.0.0');
    expect(result.checks[0]?.evidenceLevel).toBe('static_tool');
    expect(JSON.stringify(result)).not.toContain('do not copy');
    expect(input).toEqual(copy);
    expect(() =>
      assessRetryCancellationContract({ ...input, rules: Array(1001).fill(input.rules[0]) }),
    ).toThrow('invalid normalized input');
  });
});
