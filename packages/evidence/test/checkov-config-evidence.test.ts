import { describe, expect, it } from 'vitest';
import { projectCheckovConfigEvidence } from '../src/checkov-config-evidence.js';

const execution = {
  toolName: 'checkov',
  toolVersion: '3.2.0',
  tier: 0 as const,
  pinned: true,
  revision: 'abc123',
};
const inventory = [
  {
    path: 'infra/main.tf',
    changedRanges: [
      { start: 4, end: 8 },
      { start: 7, end: 10 },
    ],
  },
  { path: 'infra/other.tf', changedRanges: [{ start: 1, end: 2 }] },
];
const check = (
  checkId: string,
  resource: string,
  path: string,
  startLine: number,
  endLine: number,
  status: 'FAILED' | 'PASSED' | 'SKIPPED' = 'FAILED',
) => ({ checkId, resource, path, startLine, endLine, status });
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const report = (checks: unknown[], extras: Record<string, unknown> = {}) =>
  bytes({ revision: 'abc123', complete: true, checks, ...extras });

describe('Checkov configuration evidence', () => {
  it('projects failed checks for distinct resources and overlapping changed ranges deterministically', () => {
    const result = projectCheckovConfigEvidence({
      report: report([
        check('CKV_AWS_1', 'aws_s3_bucket.alpha', 'infra/main.tf', 6, 7),
        check('CKV_AWS_2', 'aws_s3_bucket.beta', 'infra/main.tf', 9, 12),
        check('CKV_AWS_3', 'aws_s3_bucket.gamma', 'infra/other.tf', 4, 4),
      ]),
      execution,
      expectedRevision: 'abc123',
      inventory,
    });
    expect(result.observations).toEqual([
      {
        ruleId: 'CKV_AWS_1',
        resource: 'aws_s3_bucket.alpha',
        path: 'infra/main.tf',
        startLine: 6,
        endLine: 7,
        correlation: 'changed',
        evidenceLevel: 'static_tool',
      },
      {
        ruleId: 'CKV_AWS_2',
        resource: 'aws_s3_bucket.beta',
        path: 'infra/main.tf',
        startLine: 9,
        endLine: 12,
        correlation: 'changed',
        evidenceLevel: 'static_tool',
      },
      {
        ruleId: 'CKV_AWS_3',
        resource: 'aws_s3_bucket.gamma',
        path: 'infra/other.tf',
        startLine: 4,
        endLine: 4,
        correlation: 'unchanged',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('deduplicates identical checks and reports skipped, parser-error and incomplete coverage', () => {
    const failed = check('CKV_AWS_1', 'aws_s3_bucket.alpha', 'infra/main.tf', 6, 7);
    const result = projectCheckovConfigEvidence({
      report: report(
        [
          failed,
          failed,
          check('CKV_AWS_2', 'aws_s3_bucket.beta', 'infra/main.tf', 8, 8, 'SKIPPED'),
        ],
        { complete: false, parserErrors: ['parser detail must not leak'] },
      ),
      execution,
      expectedRevision: 'abc123',
      inventory,
    });
    expect(result.observations).toHaveLength(1);
    expect(result.coverageGaps.map((gap) => gap.code)).toEqual([
      'incomplete-report',
      'parser-errors',
      'skipped-checks',
    ]);
    expect(JSON.stringify(result)).not.toContain('parser detail must not leak');
  });

  it('rejects a mismatched revision and does not locate evidence without pinned execution metadata', () => {
    expect(() =>
      projectCheckovConfigEvidence({
        report: bytes({ revision: 'other', complete: true, checks: [] }),
        execution,
        expectedRevision: 'abc123',
        inventory,
      }),
    ).toThrow('revision mismatch');
    expect(() =>
      projectCheckovConfigEvidence({
        report: report([]),
        execution: { ...execution, revision: 'stale-execution' },
        expectedRevision: 'abc123',
        inventory,
      }),
    ).toThrow('revision mismatch');
    const unpinned = projectCheckovConfigEvidence({
      report: report([check('CKV_AWS_1', 'aws_s3_bucket.alpha', 'infra/main.tf', 6, 7)]),
      execution: { ...execution, pinned: false },
      expectedRevision: 'abc123',
      inventory,
    });
    expect(unpinned.observations).toEqual([]);
    expect(unpinned.coverageGaps.map((gap) => gap.code)).toContain('unpinned-execution');
  });

  it('keeps malformed reports visible as a coverage gap and never returns raw configuration', () => {
    const result = projectCheckovConfigEvidence({
      report: bytes({
        revision: 'abc123',
        complete: true,
        checks: [
          {
            ...check('CKV_AWS_1', 'aws_s3_bucket.alpha', 'infra/main.tf', 6, 7),
            code: 'resource "aws_s3_bucket" { secret = "do-not-return" }',
          },
        ],
      }),
      execution,
      expectedRevision: 'abc123',
      inventory,
    });
    expect(JSON.stringify(result)).not.toContain('do-not-return');
    const malformed = projectCheckovConfigEvidence({
      report: Buffer.from('{'),
      execution,
      expectedRevision: 'abc123',
      inventory,
    });
    expect(malformed.observations).toEqual([]);
    expect(malformed.coverageGaps.map((gap) => gap.code)).toContain('report-parse-error');

    const malformedShape = projectCheckovConfigEvidence({
      report: bytes({ revision: 'abc123', complete: true, checks: 'oops' }),
      execution: { ...execution, pinned: false },
      expectedRevision: 'abc123',
      inventory,
    });
    expect(malformedShape.observations).toEqual([]);
    expect(malformedShape.coverageGaps.map((gap) => gap.code)).toEqual([
      'report-parse-error',
      'unpinned-execution',
    ]);

    const malformedUnpinned = projectCheckovConfigEvidence({
      report: Buffer.from('{'),
      execution: { ...execution, pinned: false },
      expectedRevision: 'abc123',
      inventory,
    });
    expect(malformedUnpinned.observations).toEqual([]);
    expect(malformedUnpinned.coverageGaps.map((gap) => gap.code)).toEqual([
      'report-parse-error',
      'unpinned-execution',
    ]);
  });
});
