import { types } from 'node:util';
import { indexChangedLines, type ChangedFile, type LineRange } from './changed-lines.js';
import { COVERAGE_MAX_BYTES, normalizeCoverage, type CoverageFormat } from './coverage.js';
import { NormalizationError, type TrustedToolProvenance } from './sarif.js';

export interface LineMapBinding {
  readonly repository: string;
  readonly head: string;
}

/** All fields are supplied and verified by a trusted caller, never inferred from report contents. */
export interface TestCoverageReport {
  readonly binding: LineMapBinding;
  readonly testId: string;
  readonly attribution: 'per-test';
  readonly format: CoverageFormat;
  readonly provenance: TrustedToolProvenance;
  readonly bytes: Uint8Array;
  readonly repositoryRoot?: string;
}

interface TestFileReport {
  readonly testId: string;
  readonly reported: boolean;
  readonly summary: {
    coveredLines: number;
    exclusiveLines: number;
    sharedLines: number;
    readonly uncoveredLines: number;
    readonly notInstrumentedLines: number;
  };
  readonly uncovered: readonly LineRange[];
  readonly notInstrumented: readonly LineRange[];
}
interface CoveredRange extends LineRange {
  readonly testCount: number;
  readonly testIds: readonly string[];
  /** The sole covering test, or null when coverage is shared. */
  readonly exclusiveTestId: string | null;
}
interface MappedFile {
  readonly path: string;
  readonly summary: {
    readonly changedLines: number;
    readonly coveredLines: number;
    readonly exclusiveLines: number;
    readonly sharedLines: number;
    readonly uncoveredLines: number;
    readonly notInstrumentedLines: number;
  };
  readonly covered: readonly CoveredRange[];
  readonly reports: readonly TestFileReport[];
}

const MAX_REPORTS = 64;
const MAX_WORK = 1_000_000;
const MAX_FILE_REPORTS = 100_000;
const MAX_ASSOCIATIONS = 100_000;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function lineCount(ranges: readonly LineRange[]): number {
  let total = 0;
  for (const range of ranges) total += range.end - range.start + 1;
  return total;
}

function withInternalFields<T extends object, F extends object>(value: T, fields: F): T & F {
  for (const [key, field] of Object.entries(fields))
    Object.defineProperty(value, key, { value: field, enumerable: false });
  return value as T & F;
}

function validBinding(binding: LineMapBinding): boolean {
  return (
    !!binding &&
    typeof binding.repository === 'string' &&
    /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/u.test(binding.repository) &&
    typeof binding.head === 'string' &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(binding.head)
  );
}

/** A report is bound to a different repository or head than the admitted input. */
export class TestpilotBindingMismatchError extends NormalizationError {
  constructor() {
    super('invalid_input');
    this.name = 'TestpilotBindingMismatchError';
  }
}

/** Builds contextual coverage from independently attributed, caller-verified reports. */
export function buildTestpilotLineMap(
  binding: LineMapBinding,
  changedFiles: readonly ChangedFile[],
  reports: readonly TestCoverageReport[],
): {
  readonly binding: LineMapBinding;
  readonly summary: { readonly changedLines: number; readonly coveredLines: number };
  readonly files: readonly MappedFile[];
} {
  const bindingSnapshot = { repository: binding?.repository, head: binding?.head };
  if (!validBinding(bindingSnapshot) || !Array.isArray(reports))
    throw new NormalizationError('invalid_input');
  const reportCount = reports.length;
  if (!Number.isSafeInteger(reportCount) || reportCount < 0)
    throw new NormalizationError('invalid_input');
  if (reportCount > MAX_REPORTS) throw new NormalizationError('size_limit');
  const changes = indexChangedLines(changedFiles);
  let changedLines = 0;
  for (const ranges of changes.values())
    for (const range of ranges) {
      // The underlying normalizer increments the endpoint; avoid unsafe integer arithmetic.
      if (range.end >= Number.MAX_SAFE_INTEGER)
        throw new NormalizationError('invalid_changed_lines');
      changedLines += range.end - range.start + 1;
    }
  if (changedLines * reportCount > MAX_WORK || changes.size * reportCount > MAX_FILE_REPORTS)
    throw new NormalizationError('size_limit');
  const stableChanges: ChangedFile[] = [...changes].map(([path, lines]) => ({ path, lines }));
  const identities = new Set<string>();
  const captured: TestCoverageReport[] = [];
  let bytes = 0;
  for (let index = 0; index < reportCount; index++) {
    if (!Object.hasOwn(reports, index)) throw new NormalizationError('invalid_input');
    const report = reports[index];
    if (!report) throw new NormalizationError('invalid_input');
    const sourceBinding = report.binding;
    const reportBinding = { repository: sourceBinding?.repository, head: sourceBinding?.head };
    const testId = report.testId;
    const attribution = report.attribution;
    if (!validBinding(reportBinding)) throw new NormalizationError('invalid_input');
    if (
      reportBinding.repository !== bindingSnapshot.repository ||
      reportBinding.head !== bindingSnapshot.head
    )
      throw new TestpilotBindingMismatchError();
    if (
      attribution !== 'per-test' ||
      typeof testId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u.test(testId) ||
      identities.has(testId)
    )
      throw new NormalizationError('invalid_input');
    identities.add(testId);
    const reportBytes = report.bytes;
    if (!types.isUint8Array(reportBytes)) throw new NormalizationError('invalid_input');
    const remaining = COVERAGE_MAX_BYTES - bytes;
    // Read the typed array getter directly so an own byteLength cannot hide the view size.
    if (Reflect.get(Uint8Array.prototype, 'byteLength', reportBytes) > remaining)
      throw new NormalizationError('size_limit');
    // A later getter can reuse the same backing storage.
    const snapshot = new Uint8Array(reportBytes);
    if (snapshot.byteLength > remaining) throw new NormalizationError('size_limit');
    bytes += snapshot.byteLength;
    const provenance = report.provenance;
    const tool = {
      toolName: provenance?.toolName,
      toolVersion: provenance?.toolVersion,
      tier: provenance?.tier,
    };
    const repositoryRoot = report.repositoryRoot;
    captured.push({
      binding: reportBinding,
      testId,
      attribution,
      bytes: snapshot,
      format: report.format,
      provenance: tool,
      ...(repositoryRoot === undefined ? {} : { repositoryRoot }),
    });
  }
  const normalized = captured
    .sort((a, b) => compare(a.testId, b.testId))
    .map((report) => ({
      testId: report.testId,
      files: normalizeCoverage(report.bytes, report.provenance, stableChanges, {
        format: report.format,
        ...(report.repositoryRoot === undefined ? {} : { repositoryRoot: report.repositoryRoot }),
      }).files,
    }));
  let coveredLines = 0;
  let associations = 0;
  function countAssociations(count: number): void {
    associations += count;
    if (associations > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');
  }
  const files: MappedFile[] = [...changes.keys()].sort(compare).map((path, fileIndex) => {
    const events: { at: number; testId: string; add: boolean }[] = [];
    const fileReports = normalized.map(({ testId, files }) => {
      const file = files[fileIndex]!;
      if (file.reported) countAssociations(file.uncovered.length + file.notInstrumented.length);
      for (const range of file.covered) {
        events.push(
          { at: range.start, testId, add: true },
          { at: range.end + 1, testId, add: false },
        );
      }
      return withInternalFields(
        {
          testId,
          reported: file.reported,
          uncovered: file.reported ? file.uncovered : [],
          notInstrumented: file.reported ? file.notInstrumented : [],
        },
        {
          summary: {
            coveredLines: 0,
            exclusiveLines: 0,
            sharedLines: 0,
            uncoveredLines: file.reported ? lineCount(file.uncovered) : 0,
            notInstrumentedLines: file.reported ? lineCount(file.notInstrumented) : 0,
          },
        },
      );
    });
    const reportById = new Map(fileReports.map((report) => [report.testId, report]));
    events.sort((a, b) => a.at - b.at || compare(a.testId, b.testId));
    const covered: CoveredRange[] = [];
    const active = new Set<string>();
    let exclusiveLines = 0;
    let sharedLines = 0;
    let previous = 0;
    let i = 0;
    while (i < events.length) {
      const at = events[i]!.at;
      if (active.size && at > previous) {
        countAssociations(active.size);
        const testIds = [...active].sort(compare);
        const spanLines = at - previous;
        covered.push(
          withInternalFields(
            { start: previous, end: at - 1, testIds },
            {
              testCount: testIds.length,
              exclusiveTestId: testIds.length === 1 ? testIds[0]! : null,
            },
          ),
        );
        coveredLines += spanLines;
        if (testIds.length === 1) exclusiveLines += spanLines;
        else sharedLines += spanLines;
        for (const testId of testIds) {
          const summary = reportById.get(testId)!.summary;
          summary.coveredLines += spanLines;
          if (testIds.length === 1) summary.exclusiveLines += spanLines;
          else summary.sharedLines += spanLines;
        }
      }
      while (i < events.length && events[i]!.at === at) {
        const event = events[i++]!;
        if (event.add) active.add(event.testId);
        else active.delete(event.testId);
      }
      previous = at;
    }
    const changedLineCount = (changes.get(path) ?? []).reduce(
      (total, range) => total + range.end - range.start + 1,
      0,
    );
    const uncoveredLines = fileReports.reduce(
      (total, report) => total + report.summary.uncoveredLines,
      0,
    );
    const notInstrumentedLines = fileReports.reduce(
      (total, report) => total + report.summary.notInstrumentedLines,
      0,
    );
    return withInternalFields(
      { path, covered, reports: fileReports },
      {
        summary: {
          changedLines: changedLineCount,
          coveredLines: lineCount(covered),
          exclusiveLines,
          sharedLines,
          uncoveredLines,
          notInstrumentedLines,
        },
      },
    );
  });
  return { binding: bindingSnapshot, summary: { changedLines, coveredLines }, files };
}
