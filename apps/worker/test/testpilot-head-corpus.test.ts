import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { ChangedFile, TestCoverageReport } from '@ctr/evidence';
import {
  assembleTestpilotHeadEvidence,
  type TestpilotBinding,
} from '../src/testpilot-head-evidence.js';

interface BaselineCase {
  id: string;
  head: string;
  changedFiles: ChangedFile[];
  reports: { testId: string; format: 'lcov' | 'cobertura-xml'; content: string }[];
}
interface BaselineCorpus {
  version: number;
  cases: BaselineCase[];
}
interface CheckRun {
  id: number;
  appId: number;
  name: string;
  headSha: string;
  status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending';
  conclusion: string | null;
}
interface CheckInventory {
  installationId: number;
  repositoryId: number;
  headSha: string;
  runs: CheckRun[];
}
interface ExpectedRange {
  start: number;
  end: number;
  kind: 'covered' | 'unknown' | 'not_instrumented';
  testIds: readonly string[];
}
type ExpectedChecks =
  | { status: 'available'; runs: CheckRun[] }
  | { status: 'unavailable'; reason: 'source_unavailable' | 'binding_mismatch' | 'invalid_data' };
type ExpectedCoverage =
  | {
      status: 'available';
      summary: { changedLines: number; coveredLines: number };
      files: { path: string; ranges: ExpectedRange[] }[];
    }
  | { status: 'unavailable'; reason: 'source_unavailable' | 'binding_mismatch' | 'invalid_data' };

interface HeadCorpusCase {
  id: string;
  baselineCaseId: string;
  changedFilesOverride?: ChangedFile[];
  binding: TestpilotBinding;
  reportBindingOverrides?: Record<string, { repository?: string; head?: string }>;
  checks: CheckInventory;
  expected: {
    checks: ExpectedChecks;
    coverage: ExpectedCoverage;
    evidenceLevel: 'model_inferred';
    countsAsClean: boolean;
  };
}
interface HeadCorpus {
  version: number;
  baselineCorpus: string;
  cases: HeadCorpusCase[];
}

const baselineCorpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/test-pilot-baseline-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as BaselineCorpus;
const headCorpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/testpilot-head-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as HeadCorpus;

const baselineById = new Map(baselineCorpus.cases.map((item) => [item.id, item]));
const provenance = { toolName: 'synthetic-coverage', toolVersion: '1', tier: 1 as const };

function expandLineLabels(files: readonly { path: string; ranges: readonly ExpectedRange[] }[]): {
  memberships: string[];
  unknown: string[];
  notInstrumented: string[];
} {
  const memberships: string[] = [];
  const unknown: string[] = [];
  const notInstrumented: string[] = [];
  for (const file of files) {
    for (const range of file.ranges) {
      for (let line = range.start; line <= range.end; line++) {
        if (range.kind === 'covered') {
          for (const testId of range.testIds) memberships.push(`${file.path}:${line}:${testId}`);
        } else if (range.kind === 'unknown') {
          unknown.push(`${file.path}:${line}`);
        } else {
          notInstrumented.push(`${file.path}:${line}`);
        }
      }
    }
  }
  return {
    memberships: memberships.sort(),
    unknown: unknown.sort(),
    notInstrumented: notInstrumented.sort(),
  };
}

function scoreLabels(expected: readonly string[], observed: readonly string[]) {
  const expectedSet = new Set(expected);
  const observedSet = new Set(observed);
  const truePositives = [...observedSet].filter((item) => expectedSet.has(item)).length;
  const extras = [...observedSet].filter((item) => !expectedSet.has(item)).length;
  const misses = [...expectedSet].filter((item) => !observedSet.has(item)).length;
  return {
    expected: expectedSet.size,
    observed: observedSet.size,
    truePositives,
    extras,
    misses,
    precision: truePositives + extras === 0 ? 1 : truePositives / (truePositives + extras),
    recall: truePositives + misses === 0 ? 1 : truePositives / (truePositives + misses),
  };
}

function countsAsClean(result: Awaited<ReturnType<typeof assembleTestpilotHeadEvidence>>): boolean {
  if (result.checks.status !== 'available' || result.coverage.status !== 'available') return false;
  const allChecksSucceeded =
    result.checks.runs.length > 0 &&
    result.checks.runs.every((run) => run.status === 'completed' && run.conclusion === 'success');
  const allLinesCovered =
    result.coverage.summary.changedLines > 0 &&
    result.coverage.summary.coveredLines === result.coverage.summary.changedLines &&
    result.coverage.files.every((file) => file.ranges.every((range) => range.kind === 'covered'));
  return allChecksSucceeded && allLinesCovered;
}

describe('TestPilot head evidence companion corpus', () => {
  it('drives the real head evidence assembler across every labeled case', async () => {
    expect(headCorpus.version).toBe(1);
    expect(headCorpus.baselineCorpus).toBe(
      'fixtures/evaluation/test-pilot-baseline-v1/corpus.json',
    );
    expect(headCorpus.cases.map((item) => item.id).sort()).toEqual([
      'clean-no-reports-empty',
      'corrected-clean-head-pass',
      'foreign-report-valid-checks',
      'seeded-overlap-mixed',
      'seeded-overlap-uninstrumented',
      'stale-check-valid-coverage',
    ]);

    const expectedMemberships: string[] = [];
    const observedMemberships: string[] = [];
    const expectedUnknown: string[] = [];
    const observedUnknown: string[] = [];
    const expectedNotInstrumented: string[] = [];
    const observedNotInstrumented: string[] = [];

    for (const testCase of headCorpus.cases) {
      const baseline = baselineById.get(testCase.baselineCaseId);
      if (!baseline) throw new Error(`missing baseline case ${testCase.baselineCaseId}`);
      const changedFiles = testCase.changedFilesOverride ?? baseline.changedFiles;
      const reports: TestCoverageReport[] = baseline.reports.map((report) => {
        const override = testCase.reportBindingOverrides?.[report.testId];
        return {
          binding: {
            repository: override?.repository ?? testCase.binding.repository,
            head: override?.head ?? testCase.binding.head,
          },
          testId: report.testId,
          attribution: 'per-test',
          format: report.format,
          provenance,
          bytes: Buffer.from(report.content),
        };
      });

      const checksReader = vi.fn(async (head: string) => {
        expect(head).toBe(testCase.binding.head);
        return testCase.checks;
      });
      const coverageReader = vi.fn(async () => ({
        binding: testCase.binding,
        reports,
      }));

      const result = await assembleTestpilotHeadEvidence(testCase.binding, changedFiles, {
        checks: checksReader,
        coverage: coverageReader,
      });

      expect(checksReader).toHaveBeenCalledTimes(1);
      expect(coverageReader).toHaveBeenCalledTimes(1);
      expect(result.binding).toEqual(testCase.binding);
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.checks).toEqual(testCase.expected.checks);
      expect(result.coverage).toEqual(testCase.expected.coverage);

      const isClean = countsAsClean(result);
      expect(isClean).toBe(testCase.expected.countsAsClean);
      if (result.checks.status === 'unavailable' || result.coverage.status === 'unavailable') {
        expect(isClean).toBe(false);
      }

      if (testCase.expected.coverage.status === 'available') {
        const expected = expandLineLabels(testCase.expected.coverage.files);
        expectedMemberships.push(...expected.memberships.map((item) => `${testCase.id}:${item}`));
        expectedUnknown.push(...expected.unknown.map((item) => `${testCase.id}:${item}`));
        expectedNotInstrumented.push(
          ...expected.notInstrumented.map((item) => `${testCase.id}:${item}`),
        );
      }
      if (result.coverage.status === 'available') {
        const observed = expandLineLabels(result.coverage.files);
        observedMemberships.push(...observed.memberships.map((item) => `${testCase.id}:${item}`));
        observedUnknown.push(...observed.unknown.map((item) => `${testCase.id}:${item}`));
        observedNotInstrumented.push(
          ...observed.notInstrumented.map((item) => `${testCase.id}:${item}`),
        );
      }
    }

    expect(scoreLabels(expectedMemberships, observedMemberships)).toEqual({
      expected: 12,
      observed: 12,
      truePositives: 12,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(scoreLabels(expectedUnknown, observedUnknown)).toEqual({
      expected: 4,
      observed: 4,
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(scoreLabels(expectedNotInstrumented, observedNotInstrumented)).toEqual({
      expected: 1,
      observed: 1,
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('isolates source unavailability for stale checks and foreign reports', async () => {
    const staleCase = headCorpus.cases.find((item) => item.id === 'stale-check-valid-coverage')!;
    const staleBaseline = baselineById.get(staleCase.baselineCaseId)!;
    const staleResult = await assembleTestpilotHeadEvidence(
      staleCase.binding,
      staleBaseline.changedFiles,
      {
        checks: async () => staleCase.checks,
        coverage: async () => ({
          binding: staleCase.binding,
          reports: staleBaseline.reports.map((report) => ({
            binding: { repository: staleCase.binding.repository, head: staleCase.binding.head },
            testId: report.testId,
            attribution: 'per-test',
            format: report.format,
            provenance,
            bytes: Buffer.from(report.content),
          })),
        }),
      },
    );
    expect(staleResult.checks).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
    expect(staleResult.coverage.status).toBe('available');
    expect(countsAsClean(staleResult)).toBe(false);

    const foreignCase = headCorpus.cases.find((item) => item.id === 'foreign-report-valid-checks')!;
    const foreignBaseline = baselineById.get(foreignCase.baselineCaseId)!;
    const foreignResult = await assembleTestpilotHeadEvidence(
      foreignCase.binding,
      foreignBaseline.changedFiles,
      {
        checks: async () => foreignCase.checks,
        coverage: async () => ({
          binding: foreignCase.binding,
          reports: foreignBaseline.reports.map((report) => ({
            binding: {
              repository:
                foreignCase.reportBindingOverrides?.[report.testId]?.repository ??
                foreignCase.binding.repository,
              head: foreignCase.binding.head,
            },
            testId: report.testId,
            attribution: 'per-test',
            format: report.format,
            provenance,
            bytes: Buffer.from(report.content),
          })),
        }),
      },
    );
    expect(foreignResult.checks.status).toBe('available');
    expect(foreignResult.coverage).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
    expect(countsAsClean(foreignResult)).toBe(false);
  });

  it('flags missing cases, changed test IDs, and unknown/not_instrumented swaps', () => {
    expect(scoreLabels(['a', 'b'], ['a'])).toMatchObject({ misses: 1, extras: 0 });
    expect(
      scoreLabels(['src/checkout.ts:10:checkout-total'], ['src/checkout.ts:10:wrong-test']),
    ).toMatchObject({ misses: 1, extras: 1, precision: 0, recall: 0 });
    const unknown = expandLineLabels([
      { path: 'src/checkout.ts', ranges: [{ start: 13, end: 13, kind: 'unknown', testIds: [] }] },
    ]);
    const uninstrumented = expandLineLabels([
      {
        path: 'src/checkout.ts',
        ranges: [{ start: 13, end: 13, kind: 'not_instrumented', testIds: [] }],
      },
    ]);
    expect(scoreLabels(unknown.unknown, uninstrumented.unknown)).toMatchObject({
      misses: 1,
      extras: 0,
    });
    expect(scoreLabels(unknown.notInstrumented, uninstrumented.notInstrumented)).toMatchObject({
      misses: 0,
      extras: 1,
    });
  });
});
