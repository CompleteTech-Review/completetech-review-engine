import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ChangedFile, LineRange } from '../src/changed-lines.js';
import type { CoverageFormat } from '../src/coverage.js';
import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type LineMapBinding,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';

interface ReportFixture {
  readonly testId: string;
  readonly lcov: string;
  readonly cobertura: string;
}

interface ExpectedCoveredRange extends LineRange {
  readonly testIds: readonly string[];
}

interface ExpectedReportEntry {
  readonly testId: string;
  readonly reported: boolean;
  readonly uncovered: readonly LineRange[];
  readonly notInstrumented: readonly LineRange[];
}

interface ExpectedFileEntry {
  readonly path: string;
  readonly covered: readonly ExpectedCoveredRange[];
  readonly reports: readonly ExpectedReportEntry[];
}

interface ParityFixture {
  readonly version: number;
  readonly description: string;
  readonly binding: LineMapBinding;
  readonly changedFiles: readonly ChangedFile[];
  readonly reports: readonly ReportFixture[];
  readonly expected: {
    readonly binding: LineMapBinding;
    readonly summary: { readonly changedLines: number; readonly coveredLines: number };
    readonly files: readonly ExpectedFileEntry[];
  };
}

const fixtureDir = new URL('./fixtures/testpilot-format-parity/', import.meta.url);
const readFixture = (name: string): string => readFileSync(new URL(name, fixtureDir), 'utf8');
const fixture = JSON.parse(readFixture('labels.json')) as ParityFixture;
const provenance = { toolName: 'synthetic-coverage', toolVersion: '1', tier: 1 as const };

function buildReports(
  format: CoverageFormat,
  binding: LineMapBinding = fixture.binding,
  transform?: (testId: string, content: string) => string,
): TestCoverageReport[] {
  return fixture.reports.map((entry) => {
    const raw = readFixture(format === 'lcov' ? entry.lcov : entry.cobertura);
    const content = transform ? transform(entry.testId, raw) : raw;
    return {
      binding,
      testId: entry.testId,
      attribution: 'per-test',
      format,
      provenance,
      bytes: Buffer.from(content),
    };
  });
}

function swapAdjacentLcovHits(testId: string, content: string): string {
  if (testId === 'test-alpha') {
    return content.replace('DA:13,1\nDA:14,0', 'DA:13,0\nDA:14,1');
  }
  if (testId === 'test-beta') {
    return content.replace('DA:13,0\nDA:14,1', 'DA:13,1\nDA:14,0');
  }
  return content;
}

function swapAdjacentCoberturaHits(testId: string, content: string): string {
  if (testId === 'test-alpha') {
    return content.replace(
      '<line number="13" hits="1" />\n            <line number="14" hits="0" />',
      '<line number="13" hits="0" />\n            <line number="14" hits="1" />',
    );
  }
  if (testId === 'test-beta') {
    return content.replace(
      '<line number="13" hits="0" />\n            <line number="14" hits="1" />',
      '<line number="13" hits="1" />\n            <line number="14" hits="0" />',
    );
  }
  return content;
}

describe('TestPilot LCOV and Cobertura format parity corpus', () => {
  it('matches independent labels and achieves exact parity across formats', () => {
    expect(fixture.version).toBe(1);

    const lcovResult = buildTestpilotLineMap(
      fixture.binding,
      fixture.changedFiles,
      buildReports('lcov'),
    );
    const coberturaResult = buildTestpilotLineMap(
      fixture.binding,
      fixture.changedFiles,
      buildReports('cobertura-xml'),
    );

    expect(lcovResult).toEqual(fixture.expected);
    expect(coberturaResult).toEqual(fixture.expected);
    expect(lcovResult).toEqual(coberturaResult);

    // Reversed input order produces the exact same output for both formats.
    expect(
      buildTestpilotLineMap(fixture.binding, fixture.changedFiles, buildReports('lcov').reverse()),
    ).toEqual(lcovResult);
    expect(
      buildTestpilotLineMap(
        fixture.binding,
        fixture.changedFiles,
        buildReports('cobertura-xml').reverse(),
      ),
    ).toEqual(coberturaResult);

    // Spot-check the required edge cases against the exact paths.
    const discount = lcovResult.files.find((file) => file.path === 'src/billing/discount.ts')!;
    expect(discount.covered).toEqual([
      { start: 10, end: 10, testIds: ['test-alpha'] },
      { start: 11, end: 11, testIds: ['test-alpha', 'test-beta'] },
      { start: 13, end: 13, testIds: ['test-alpha'] },
      { start: 14, end: 14, testIds: ['test-beta'] },
    ]);
    expect(discount.reports.every((report) => report.reported)).toBe(true);
    expect(
      discount.reports.every((report) =>
        report.uncovered.some((range) => range.start <= 12 && range.end >= 12),
      ),
    ).toBe(true);
    expect(
      discount.reports.every((report) =>
        report.notInstrumented.some((range) => range.start === 15 && range.end === 15),
      ),
    ).toBe(true);

    const invoice = lcovResult.files.find((file) => file.path === 'src/billing/invoice.ts')!;
    expect(invoice.reports.find((report) => report.testId === 'test-alpha')?.reported).toBe(false);
    expect(invoice.reports.find((report) => report.testId === 'test-beta')?.reported).toBe(true);

    const untracked = lcovResult.files.find((file) => file.path === 'src/billing/untracked.ts')!;
    expect(untracked.covered).toEqual([]);
    expect(untracked.reports.every((report) => !report.reported)).toBe(true);
  });

  it('proves equal totals cannot hide swapped hit attribution in either format', () => {
    const baseline = buildTestpilotLineMap(
      fixture.binding,
      fixture.changedFiles,
      buildReports('lcov'),
    );
    const swappedLcovReports = buildReports('lcov', fixture.binding, swapAdjacentLcovHits);
    const swappedCoberturaReports = buildReports(
      'cobertura-xml',
      fixture.binding,
      swapAdjacentCoberturaHits,
    );

    // Ensure the mutation actually changed the underlying bytes.
    for (const [index, entry] of fixture.reports.entries()) {
      expect(Buffer.from(swappedLcovReports[index]!.bytes).toString('utf8')).not.toBe(
        readFixture(entry.lcov),
      );
      expect(Buffer.from(swappedCoberturaReports[index]!.bytes).toString('utf8')).not.toBe(
        readFixture(entry.cobertura),
      );
    }

    const swappedLcov = buildTestpilotLineMap(
      fixture.binding,
      fixture.changedFiles,
      swappedLcovReports,
    );
    const swappedCobertura = buildTestpilotLineMap(
      fixture.binding,
      fixture.changedFiles,
      swappedCoberturaReports,
    );

    // Totals stay identical even though ownership of lines 13 and 14 is inverted.
    expect(swappedLcov.summary).toEqual(baseline.summary);
    expect(swappedCobertura.summary).toEqual(baseline.summary);
    expect(swappedLcov.files.map((file) => file.covered.length)).toEqual(
      baseline.files.map((file) => file.covered.length),
    );
    expect(swappedCobertura.files.map((file) => file.covered.length)).toEqual(
      baseline.files.map((file) => file.covered.length),
    );

    // Exact attribution catches the swap against both independent labels and the paired format.
    expect(swappedLcov).not.toEqual(fixture.expected);
    expect(swappedCobertura).not.toEqual(fixture.expected);
    expect(swappedLcov).not.toEqual(
      buildTestpilotLineMap(fixture.binding, fixture.changedFiles, buildReports('cobertura-xml')),
    );
    expect(swappedCobertura).not.toEqual(baseline);

    const swappedDiscount = swappedLcov.files.find(
      (file) => file.path === 'src/billing/discount.ts',
    )!;
    expect(swappedDiscount.covered).toEqual([
      { start: 10, end: 10, testIds: ['test-alpha'] },
      { start: 11, end: 11, testIds: ['test-alpha', 'test-beta'] },
      { start: 13, end: 13, testIds: ['test-beta'] },
      { start: 14, end: 14, testIds: ['test-alpha'] },
    ]);
  });

  it('rejects a report bound to a mismatched head in both formats', () => {
    const mismatchedBinding: LineMapBinding = {
      repository: fixture.binding.repository,
      head: 'b'.repeat(40),
    };

    for (const format of ['lcov', 'cobertura-xml'] as const) {
      const reports = buildReports(format);
      const mismatched = reports.map((report, index) =>
        index === 1 ? { ...report, binding: mismatchedBinding } : report,
      );
      expect(() =>
        buildTestpilotLineMap(fixture.binding, fixture.changedFiles, mismatched),
      ).toThrow(TestpilotBindingMismatchError);
    }
  });
});
