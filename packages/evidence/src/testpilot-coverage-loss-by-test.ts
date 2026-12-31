import { NormalizationError } from './sarif.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';
import type { ChangedFile, LineRange } from './changed-lines.js';

export interface TestpilotLineCorrespondence {
  readonly base: { readonly path: string; readonly line: number };
  readonly head: { readonly path: string; readonly line: number };
}
export interface TestpilotTestCorrespondence {
  readonly baseTestId: string;
  readonly headTestId: string;
}
export interface TestpilotCoverageSide {
  readonly binding: LineMapBinding;
  readonly changedFiles: readonly ChangedFile[];
  readonly reports: readonly TestCoverageReport[];
}
export type TestpilotCoverageJudgment =
  | 'coverage-lost'
  | 'still-covered'
  | 'base-uncovered'
  | 'head-uncovered'
  | 'base-report-missing'
  | 'head-report-missing'
  | 'test-renamed'
  | 'new-line'
  | 'uninstrumented';
export interface TestpilotCoverageLossResult {
  readonly evidenceLevel: 'model_inferred';
  readonly summary: { readonly coverageLosses: number; readonly compared: number };
  readonly judgments: readonly {
    readonly basePath?: string;
    readonly baseLine?: number;
    readonly headPath: string;
    readonly headLine: number;
    readonly baseTestId?: string;
    readonly headTestId?: string;
    readonly judgment: TestpilotCoverageJudgment;
  }[];
}

const id = (path: string, line: number): string => `${path}\0${line}`;
const covered = (
  file: { covered: readonly { start: number; end: number; testIds: readonly string[] }[] },
  line: number,
  testId: string,
) =>
  file.covered.some(
    (range) => range.start <= line && line <= range.end && range.testIds.includes(testId),
  );
const instrumented = (
  mapFile: { covered: readonly { start: number; end: number; testIds: readonly string[] }[] },
  file: { reported: boolean; uncovered: readonly LineRange[] },
  line: number,
  testId: string,
) =>
  file.reported &&
  (covered(mapFile, line, testId) ||
    file.uncovered.some((range) => range.start <= line && line <= range.end));

/** Compare independently bound base/head maps. Correspondences are trusted, explicit one-to-one inputs. */
export function compareTestpilotCoverageLossByTest(input: {
  readonly base: TestpilotCoverageSide;
  readonly head: TestpilotCoverageSide;
  readonly lines: readonly TestpilotLineCorrespondence[];
  readonly tests: readonly TestpilotTestCorrespondence[];
}): TestpilotCoverageLossResult {
  if (!Array.isArray(input.lines) || !Array.isArray(input.tests))
    throw new NormalizationError('invalid_input');
  const lineBase = new Set<string>();
  const lineHead = new Set<string>();
  for (const pair of input.lines) {
    if (
      !pair ||
      typeof pair.base?.path !== 'string' ||
      typeof pair.head?.path !== 'string' ||
      !Number.isSafeInteger(pair.base.line) ||
      pair.base.line < 1 ||
      !Number.isSafeInteger(pair.head.line) ||
      pair.head.line < 1
    )
      throw new NormalizationError('invalid_input');
    const a = id(pair.base.path, pair.base.line);
    const b = id(pair.head.path, pair.head.line);
    if (lineBase.has(a) || lineHead.has(b)) throw new NormalizationError('invalid_input');
    lineBase.add(a);
    lineHead.add(b);
  }
  const testBase = new Set<string>();
  const testHead = new Set<string>();
  for (const pair of input.tests) {
    if (
      !pair ||
      !pair.baseTestId ||
      !pair.headTestId ||
      testBase.has(pair.baseTestId) ||
      testHead.has(pair.headTestId)
    )
      throw new NormalizationError('invalid_input');
    testBase.add(pair.baseTestId);
    testHead.add(pair.headTestId);
  }
  const baseMap = buildTestpilotLineMap(
    input.base.binding,
    input.base.changedFiles,
    input.base.reports,
  );
  const headMap = buildTestpilotLineMap(
    input.head.binding,
    input.head.changedFiles,
    input.head.reports,
  );
  const baseFiles = new Map(baseMap.files.map((file) => [file.path, file]));
  const headReports = new Set(input.head.reports.map((report) => report.testId));
  const judgments: TestpilotCoverageLossResult['judgments'][number][] = [];
  let coverageLosses = 0;
  let compared = 0;
  const pairsByHead = new Map(
    input.lines.map((pair) => [id(pair.head.path, pair.head.line), pair]),
  );
  for (const file of headMap.files)
    for (const range of input.head.changedFiles.find((entry) => entry.path === file.path)?.lines ??
      [])
      for (let line = range.start; line <= range.end; line++) {
        const correspondence = pairsByHead.get(id(file.path, line));
        if (!correspondence) {
          judgments.push({ headPath: file.path, headLine: line, judgment: 'new-line' });
          continue;
        }
        const oldFile = baseFiles.get(correspondence.base.path);
        const oldReportIds = new Set(input.base.reports.map((report) => report.testId));
        for (const test of input.tests) {
          const oldStatus = oldFile?.reports.find((report) => report.testId === test.baseTestId);
          const newStatus = file.reports.find((report) => report.testId === test.headTestId);
          let judgment: TestpilotCoverageJudgment;
          if (!oldReportIds.has(test.baseTestId)) judgment = 'base-report-missing';
          else if (!headReports.has(test.headTestId)) judgment = 'head-report-missing';
          else if (!oldStatus?.reported || !newStatus?.reported)
            judgment = !oldStatus?.reported ? 'base-report-missing' : 'head-report-missing';
          else if (
            !instrumented(oldFile!, oldStatus, correspondence.base.line, test.baseTestId) ||
            !instrumented(file, newStatus, line, test.headTestId)
          )
            judgment = 'uninstrumented';
          else if (!covered(oldFile!, correspondence.base.line, test.baseTestId))
            judgment = 'base-uncovered';
          else if (covered(file, line, test.headTestId)) judgment = 'still-covered';
          else {
            judgment = 'head-uncovered';
            coverageLosses++;
          }
          compared++;
          judgments.push({
            basePath: correspondence.base.path,
            baseLine: correspondence.base.line,
            headPath: file.path,
            headLine: line,
            baseTestId: test.baseTestId,
            headTestId: test.headTestId,
            judgment,
          });
        }
        for (const testId of oldFile?.reports.map((report) => report.testId) ?? [])
          if (!testBase.has(testId)) {
            judgments.push({
              basePath: correspondence.base.path,
              baseLine: correspondence.base.line,
              headPath: file.path,
              headLine: line,
              baseTestId: testId,
              judgment: 'test-renamed',
            });
          }
      }
  return { evidenceLevel: 'model_inferred', summary: { coverageLosses, compared }, judgments };
}
