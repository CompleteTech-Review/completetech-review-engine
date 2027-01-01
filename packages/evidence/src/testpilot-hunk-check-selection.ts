import { types } from 'node:util';
import type { LineRange } from './changed-lines.js';
import { COVERAGE_MAX_BYTES } from './coverage.js';
import { NormalizationError } from './sarif.js';
import {
  buildTestpilotHunkAttribution,
  type TestpilotHunkAttributionEntry,
  type TestpilotHunkFile,
} from './testpilot-hunk-attribution.js';
import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

const MAX_LINKS = 100_000;
const MAX_RUNS = 100_000;
const MAX_ASSOCIATIONS = 100_000;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const validBinding = (binding: {
  readonly repository: unknown;
  readonly head: unknown;
}): binding is LineMapBinding =>
  typeof binding.repository === 'string' &&
  /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/u.test(binding.repository) &&
  typeof binding.head === 'string' &&
  /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(binding.head);

const validId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const validTestId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u.test(value);

export type TestpilotCheckOutcome = 'passing' | 'failing' | 'pending' | 'unknown';

export type TestpilotCheckLinkStatus =
  'linked' | 'unlinked' | 'conflicted' | 'missing_from_inventory';

export type TestpilotHunkCheckStatus =
  | 'passing'
  | 'partial_passing'
  | 'failing_only'
  | 'pending_only'
  | 'unknown'
  | 'unlinked_only'
  | 'uncovered';

/** A caller-verified link from a per-test coverage identity to a scoped check run. */
export interface TestpilotCheckLink {
  readonly testId: string;
  readonly checkRunId: number;
  readonly appId: number;
}

export interface TestpilotCheckLinks {
  readonly binding: LineMapBinding;
  readonly links: readonly TestpilotCheckLink[];
}

export interface TestpilotCheckRun {
  readonly id: number;
  readonly appId: number;
  readonly status: string;
  readonly conclusion: string | null;
}

/**
 * Caller-supplied check inventory scoped to the admitted binding.
 * `complete` is true only when every relevant check run for this binding is included.
 */
export interface TestpilotCheckInventory {
  readonly binding: LineMapBinding;
  readonly complete: boolean;
  readonly runs: readonly TestpilotCheckRun[];
}

export interface TestpilotHunkCheckTest {
  readonly testId: string;
  readonly checkRunId: number | null;
  readonly appId: number | null;
  readonly outcome: TestpilotCheckOutcome;
  readonly linkStatus: TestpilotCheckLinkStatus;
}

export interface TestpilotHunkCheckSelectionEntry extends TestpilotHunkAttributionEntry {
  readonly status: TestpilotHunkCheckStatus;
  readonly passingCoveredLines: number;
  readonly unpassedLineRanges: readonly LineRange[];
  readonly tests: readonly TestpilotHunkCheckTest[];
  readonly passingTestIds: readonly string[];
  readonly failingTestIds: readonly string[];
  readonly pendingTestIds: readonly string[];
  readonly unknownTestIds: readonly string[];
  readonly unlinkedTestIds: readonly string[];
}

export interface TestpilotHunkCheckSelectionFile {
  readonly path: string;
  readonly unobservedTestIds: readonly string[];
  readonly hunks: readonly TestpilotHunkCheckSelectionEntry[];
}

export interface TestpilotHunkCheckSelectionSummary {
  readonly changedLines: number;
  readonly coveredLines: number;
  readonly passingCoveredLines: number;
  readonly unpassedLines: number;
  readonly hunks: number;
  readonly passingHunks: number;
  readonly partialPassingHunks: number;
  readonly failingOnlyHunks: number;
  readonly pendingOnlyHunks: number;
  readonly unlinkedOnlyHunks: number;
  readonly unknownHunks: number;
  readonly uncoveredHunks: number;
}

export interface TestpilotHunkCheckSelection {
  readonly binding: LineMapBinding;
  readonly evidenceLevel: 'model_inferred';
  readonly contextual: true;
  readonly executesTests: false;
  readonly infersReproduction: false;
  readonly inventoryComplete: boolean;
  readonly summary: TestpilotHunkCheckSelectionSummary;
  readonly files: readonly TestpilotHunkCheckSelectionFile[];
}

interface MutableLineRange {
  readonly start: number;
  end: number;
}

function appendOrMerge(ranges: MutableLineRange[], start: number, end: number): void {
  const last = ranges.at(-1);
  if (last && start <= last.end + 1) {
    if (end > last.end) last.end = end;
    return;
  }
  ranges.push({ start, end });
}

function complementRanges(
  hunkStart: number,
  hunkEnd: number,
  covered: readonly LineRange[],
): LineRange[] {
  const gaps: LineRange[] = [];
  let cursor = hunkStart;
  for (const range of covered) {
    if (range.start > cursor) gaps.push({ start: cursor, end: range.start - 1 });
    cursor = Math.max(cursor, range.end + 1);
  }
  if (cursor <= hunkEnd) gaps.push({ start: cursor, end: hunkEnd });
  return gaps;
}

function classifyOutcome(status: string, conclusion: string | null): TestpilotCheckOutcome {
  if (status === 'completed') {
    if (conclusion === 'success') return 'passing';
    if (
      conclusion === 'failure' ||
      conclusion === 'timed_out' ||
      conclusion === 'cancelled' ||
      conclusion === 'action_required'
    ) {
      return 'failing';
    }
    return 'unknown';
  }
  if (status === 'queued' || status === 'in_progress') return 'pending';
  return 'unknown';
}

function snapshotMatchingBinding(
  source: LineMapBinding | undefined,
  expected: LineMapBinding,
): LineMapBinding {
  const snapshot = { repository: source?.repository, head: source?.head };
  if (!validBinding(snapshot)) throw new NormalizationError('invalid_input');
  if (snapshot.repository !== expected.repository || snapshot.head !== expected.head) {
    throw new TestpilotBindingMismatchError();
  }
  return snapshot;
}

function snapshotChangedFiles(changedFiles: readonly TestpilotHunkFile[]): TestpilotHunkFile[] {
  if (!Array.isArray(changedFiles)) throw new NormalizationError('invalid_changed_lines');
  const out: TestpilotHunkFile[] = [];
  for (let i = 0; i < changedFiles.length; i++) {
    if (!Object.hasOwn(changedFiles, i)) throw new NormalizationError('invalid_changed_lines');
    const file = changedFiles[i];
    if (!file || !Array.isArray(file.hunks)) throw new NormalizationError('invalid_changed_lines');
    const hunks = [];
    for (let j = 0; j < file.hunks.length; j++) {
      if (!Object.hasOwn(file.hunks, j)) throw new NormalizationError('invalid_changed_lines');
      const hunk = file.hunks[j];
      if (!hunk) throw new NormalizationError('invalid_changed_lines');
      hunks.push({ id: hunk.id, start: hunk.start, end: hunk.end });
    }
    out.push({ path: file.path, hunks });
  }
  return out;
}

function snapshotReports(reports: readonly TestCoverageReport[]): TestCoverageReport[] {
  if (!Array.isArray(reports)) throw new NormalizationError('invalid_input');
  const out: TestCoverageReport[] = [];
  let totalBytes = 0;
  for (let i = 0; i < reports.length; i++) {
    if (!Object.hasOwn(reports, i)) throw new NormalizationError('invalid_input');
    const report = reports[i];
    if (!report) throw new NormalizationError('invalid_input');
    const rawBytes = report.bytes;
    if (!types.isUint8Array(rawBytes)) throw new NormalizationError('invalid_input');
    const remaining = COVERAGE_MAX_BYTES - totalBytes;
    if (Reflect.get(Uint8Array.prototype, 'byteLength', rawBytes) > remaining) {
      throw new NormalizationError('size_limit');
    }
    const bytes = new Uint8Array(rawBytes);
    if (bytes.byteLength > remaining) throw new NormalizationError('size_limit');
    totalBytes += bytes.byteLength;
    const sourceBinding = report.binding;
    const provenance = report.provenance;
    const repositoryRoot = report.repositoryRoot;
    out.push({
      binding: { repository: sourceBinding?.repository, head: sourceBinding?.head },
      testId: report.testId,
      attribution: report.attribution,
      format: report.format,
      provenance: {
        toolName: provenance?.toolName,
        toolVersion: provenance?.toolVersion,
        tier: provenance?.tier,
      },
      bytes,
      ...(repositoryRoot === undefined ? {} : { repositoryRoot }),
    });
  }
  return out;
}

function indexCheckInventory(
  inventory: TestpilotCheckInventory,
  expected: LineMapBinding,
): { readonly complete: boolean; readonly runs: ReadonlyMap<string, TestpilotCheckRun> } {
  if (!inventory || typeof inventory !== 'object') throw new NormalizationError('invalid_input');
  snapshotMatchingBinding(inventory.binding, expected);
  const complete = inventory.complete;
  if (typeof complete !== 'boolean' || !Array.isArray(inventory.runs)) {
    throw new NormalizationError('invalid_input');
  }
  if (inventory.runs.length > MAX_RUNS) throw new NormalizationError('size_limit');
  const runs = new Map<string, TestpilotCheckRun>();
  for (let i = 0; i < inventory.runs.length; i++) {
    if (!Object.hasOwn(inventory.runs, i)) throw new NormalizationError('invalid_input');
    const candidate = inventory.runs[i];
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      throw new NormalizationError('invalid_input');
    }
    const id = candidate.id;
    const appId = candidate.appId;
    const status = candidate.status;
    const conclusion = candidate.conclusion;
    if (
      !validId(id) ||
      !validId(appId) ||
      typeof status !== 'string' ||
      status.length === 0 ||
      (conclusion !== null && typeof conclusion !== 'string')
    ) {
      throw new NormalizationError('invalid_input');
    }
    const key = `${id}:${appId}`;
    const existing = runs.get(key);
    if (existing) {
      if (existing.status !== status || existing.conclusion !== conclusion) {
        throw new NormalizationError('invalid_input');
      }
      continue;
    }
    runs.set(key, { id, appId, status, conclusion });
  }
  return { complete, runs };
}

function indexCheckLinks(
  source: TestpilotCheckLinks,
  expected: LineMapBinding,
): {
  readonly links: ReadonlyMap<string, { readonly checkRunId: number; readonly appId: number }>;
  readonly conflicted: ReadonlySet<string>;
} {
  if (!source || typeof source !== 'object') throw new NormalizationError('invalid_input');
  snapshotMatchingBinding(source.binding, expected);
  if (!Array.isArray(source.links)) throw new NormalizationError('invalid_input');
  if (source.links.length > MAX_LINKS) throw new NormalizationError('size_limit');
  const links = new Map<string, { readonly checkRunId: number; readonly appId: number }>();
  const conflicted = new Set<string>();
  for (let i = 0; i < source.links.length; i++) {
    if (!Object.hasOwn(source.links, i)) throw new NormalizationError('invalid_input');
    const candidate = source.links[i];
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      throw new NormalizationError('invalid_input');
    }
    const testId = candidate.testId;
    const checkRunId = candidate.checkRunId;
    const appId = candidate.appId;
    if (!validTestId(testId) || !validId(checkRunId) || !validId(appId)) {
      throw new NormalizationError('invalid_input');
    }
    const prior = links.get(testId);
    if (prior) {
      if (prior.checkRunId !== checkRunId || prior.appId !== appId) {
        links.delete(testId);
        conflicted.add(testId);
      }
      continue;
    }
    if (!conflicted.has(testId)) links.set(testId, { checkRunId, appId });
  }
  return { links, conflicted };
}

/**
 * Joins `buildTestpilotHunkAttribution` to caller-verified test-to-check links and a
 * scoped check inventory. Computes the exact line ranges in each hunk still lacking a
 * passing linked witness using `buildTestpilotLineMap`.
 *
 * Output is contextual only (`model_inferred`): this function never executes tests,
 * infers reproduction, or calls GitHub.
 */
export function buildTestpilotHunkCheckSelection(
  binding: LineMapBinding,
  changedFiles: readonly TestpilotHunkFile[],
  reports: readonly TestCoverageReport[],
  checkLinks: TestpilotCheckLinks,
  checkInventory: TestpilotCheckInventory,
): TestpilotHunkCheckSelection {
  const bindingSnapshot = { repository: binding?.repository, head: binding?.head };
  if (!validBinding(bindingSnapshot)) throw new NormalizationError('invalid_input');

  const stableFiles = snapshotChangedFiles(changedFiles);
  const stableReports = snapshotReports(reports);
  const inventory = indexCheckInventory(checkInventory, bindingSnapshot);
  const { links, conflicted } = indexCheckLinks(checkLinks, bindingSnapshot);

  // Validate hunk identities/boundaries and compute attribution on snapshotted inputs.
  const attribution = buildTestpilotHunkAttribution(bindingSnapshot, stableFiles, stableReports);
  // Read line-level witness intervals and per-file observation status from the line mapper.
  const lineMap = buildTestpilotLineMap(
    bindingSnapshot,
    attribution.files.map((file) => ({ path: file.path, lines: file.hunks })),
    stableReports,
  );

  const testResolutionCache = new Map<string, TestpilotHunkCheckTest>();
  const resolveTest = (testId: string): TestpilotHunkCheckTest => {
    const cached = testResolutionCache.get(testId);
    if (cached) return cached;
    let resolved: TestpilotHunkCheckTest;
    if (conflicted.has(testId)) {
      resolved = {
        testId,
        checkRunId: null,
        appId: null,
        outcome: 'unknown',
        linkStatus: 'conflicted',
      };
    } else {
      const link = links.get(testId);
      if (!link) {
        resolved = {
          testId,
          checkRunId: null,
          appId: null,
          outcome: 'unknown',
          linkStatus: 'unlinked',
        };
      } else {
        const run = inventory.runs.get(`${link.checkRunId}:${link.appId}`);
        if (!run) {
          resolved = {
            testId,
            checkRunId: link.checkRunId,
            appId: link.appId,
            outcome: 'unknown',
            linkStatus: inventory.complete ? 'unlinked' : 'missing_from_inventory',
          };
        } else {
          resolved = {
            testId,
            checkRunId: link.checkRunId,
            appId: link.appId,
            outcome: classifyOutcome(run.status, run.conclusion),
            linkStatus: 'linked',
          };
        }
      }
    }
    testResolutionCache.set(testId, resolved);
    return resolved;
  };

  let associations = 0;
  let passingCoveredLines = 0;
  let unpassedLines = 0;
  let totalHunks = 0;
  let passingHunks = 0;
  let partialPassingHunks = 0;
  let failingOnlyHunks = 0;
  let pendingOnlyHunks = 0;
  let unlinkedOnlyHunks = 0;
  let unknownHunks = 0;
  let uncoveredHunks = 0;

  const files: TestpilotHunkCheckSelectionFile[] = attribution.files.map((file, fileIndex) => {
    const mapped = lineMap.files[fileIndex];
    if (!mapped || mapped.path !== file.path) throw new NormalizationError('invalid_input');

    const unobservedTestIds = mapped.reports
      .filter((entry) => !entry.reported)
      .map((entry) => entry.testId)
      .sort(compare);

    let rangeIndex = 0;
    const hunks: TestpilotHunkCheckSelectionEntry[] = file.hunks.map((hunk) => {
      while (rangeIndex < mapped.covered.length && mapped.covered[rangeIndex]!.end < hunk.start) {
        rangeIndex++;
      }

      const passingRanges: MutableLineRange[] = [];
      for (let i = rangeIndex; i < mapped.covered.length; i++) {
        const range = mapped.covered[i]!;
        if (range.start > hunk.end) break;
        if (range.testIds.some((testId) => resolveTest(testId).outcome === 'passing')) {
          appendOrMerge(
            passingRanges,
            Math.max(hunk.start, range.start),
            Math.min(hunk.end, range.end),
          );
        }
      }

      let hunkPassingLines = 0;
      for (const range of passingRanges) hunkPassingLines += range.end - range.start + 1;
      const unpassedLineRanges = complementRanges(hunk.start, hunk.end, passingRanges);

      const tests = hunk.testIds.map((testId) => resolveTest(testId));
      const passingTestIds: string[] = [];
      const failingTestIds: string[] = [];
      const pendingTestIds: string[] = [];
      const unknownTestIds: string[] = [];
      const unlinkedTestIds: string[] = [];

      for (const test of tests) {
        if (test.linkStatus === 'unlinked' || test.linkStatus === 'conflicted') {
          unlinkedTestIds.push(test.testId);
        } else if (test.outcome === 'passing') {
          passingTestIds.push(test.testId);
        } else if (test.outcome === 'failing') {
          failingTestIds.push(test.testId);
        } else if (test.outcome === 'pending') {
          pendingTestIds.push(test.testId);
        } else {
          unknownTestIds.push(test.testId);
        }
      }

      associations += tests.length + unpassedLineRanges.length;
      if (associations > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');

      let status: TestpilotHunkCheckStatus;
      if (hunkPassingLines === hunk.changedLines) {
        status = 'passing';
        passingHunks++;
      } else if (hunkPassingLines > 0) {
        status = 'partial_passing';
        partialPassingHunks++;
      } else if (tests.length === 0) {
        status = 'uncovered';
        uncoveredHunks++;
      } else if (unknownTestIds.length > 0) {
        status = 'unknown';
        unknownHunks++;
      } else if (failingTestIds.length > 0) {
        status = 'failing_only';
        failingOnlyHunks++;
      } else if (pendingTestIds.length > 0) {
        status = 'pending_only';
        pendingOnlyHunks++;
      } else {
        status = 'unlinked_only';
        unlinkedOnlyHunks++;
      }

      totalHunks++;
      passingCoveredLines += hunkPassingLines;
      unpassedLines += hunk.changedLines - hunkPassingLines;

      return {
        ...hunk,
        status,
        passingCoveredLines: hunkPassingLines,
        unpassedLineRanges,
        tests,
        passingTestIds,
        failingTestIds,
        pendingTestIds,
        unknownTestIds,
        unlinkedTestIds,
      };
    });

    return { path: file.path, unobservedTestIds, hunks };
  });

  return {
    binding: attribution.binding,
    evidenceLevel: 'model_inferred',
    contextual: true,
    executesTests: false,
    infersReproduction: false,
    inventoryComplete: inventory.complete,
    summary: {
      changedLines: attribution.summary.changedLines,
      coveredLines: attribution.summary.coveredLines,
      passingCoveredLines,
      unpassedLines,
      hunks: totalHunks,
      passingHunks,
      partialPassingHunks,
      failingOnlyHunks,
      pendingOnlyHunks,
      unlinkedOnlyHunks,
      unknownHunks,
      uncoveredHunks,
    },
    files,
  };
}
