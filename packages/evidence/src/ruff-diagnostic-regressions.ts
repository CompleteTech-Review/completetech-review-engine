import { repositoryRelativePath, type ChangeMatch } from './changed-lines.js';
import type { RuffChangeEvidence, RuffDiagnosticObservation } from './ruff-change-evidence.js';
import { NormalizationError, SARIF_MAX_RESULTS, unsafeCharacters } from './sarif.js';

export const RUFF_REGRESSION_MAX_DIAGNOSTICS = SARIF_MAX_RESULTS;
export const RUFF_REGRESSION_MAX_FILE_MAPPINGS = 5000;
export const RUFF_REGRESSION_MAX_LINE_MAPPINGS = 20_000;

const MAX_ID_LENGTH = 256;
const MAX_RULE_ID_LENGTH = 256;
const MAX_MESSAGE_LENGTH = 4096;

const VALID_SEVERITIES = new Set(['high', 'medium', 'low', 'info']);
const VALID_CHANGE_MATCHES = new Set<ChangeMatch>([
  'changed_line',
  'changed_file',
  'unchanged_file',
  'unmapped',
]);

/**
 * Trusted execution and configuration provenance supplied by the caller's
 * execution boundary. Never inferred from SARIF metadata.
 */
export interface RuffExecutionProvenance {
  readonly toolName: 'ruff';
  readonly toolVersion: string;
  readonly tier: 0;
  readonly configDigest: string;
  readonly executed: boolean;
}

export interface RuffDiagnosticSnapshot {
  readonly report: RuffChangeEvidence;
  readonly status: 'complete' | 'partial' | 'failed';
  readonly provenance: RuffExecutionProvenance;
}

/**
 * A contiguous, equal-length line mapping between a base file and a head file.
 * Every base line `L` in `[baseStart, baseEnd]` maps to
 * `headStart + (L - baseStart)` in `[headStart, headEnd]`.
 */
export interface LineRangeMapping {
  readonly baseStart: number;
  readonly baseEnd: number;
  readonly headStart: number;
  readonly headEnd: number;
}

/**
 * Trusted 1-to-1 correspondence between a base file path and a head file path,
 * covering file renames and line shifts via disjoint range mappings.
 */
export interface MappedFileCorrespondence {
  readonly basePath: string;
  readonly headPath: string;
  readonly lineRanges: readonly LineRangeMapping[];
}

export interface RuffDiagnosticRegressionEntry {
  readonly status:
    | 'newly_introduced_changed_line'
    | 'shifted_pre_existing'
    | 'unchanged_pre_existing'
    | 'newly_introduced_other'
    | 'unmapped_head';
  readonly ruleId: string;
  readonly severity: 'high' | 'medium' | 'low' | 'info';
  readonly message: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  /** 1-based deterministic index among identical `(path, ruleId, startLine, endLine)` entries in head. */
  readonly occurrenceIndex: number;
  readonly changeMatch: ChangeMatch;
  readonly overlapsChangedLines: boolean;
  readonly basePath?: string;
  readonly baseStartLine?: number;
  readonly baseEndLine?: number;
}

export interface RuffDiagnosticBaseEntry {
  readonly status: 'resolved_from_base' | 'unmapped_base';
  readonly ruleId: string;
  readonly severity: 'high' | 'medium' | 'low' | 'info';
  readonly message: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly occurrenceIndex: number;
}

export interface RuffDiagnosticRegressionCounts {
  readonly newlyIntroducedChangedLine: number;
  readonly shiftedPreExisting: number;
  readonly unchangedPreExisting: number;
  readonly newlyIntroducedOther: number;
  readonly unmappedHead: number;
  readonly resolvedFromBase: number;
  readonly unmappedBase: number;
}

export type RuffDiagnosticInconclusiveReason =
  | 'failed_report'
  | 'partial_report'
  | 'not_executed'
  | 'report_provenance_mismatch'
  | 'provenance_mismatch';

export type RuffDiagnosticRegressionResult =
  | {
      readonly comparable: true;
      readonly status: 'compared';
      readonly evidenceLevel: 'static_tool';
      readonly evidenceCeiling: 'static_tool';
      readonly tier: 0;
      readonly tool: { readonly name: 'ruff'; readonly version: string };
      readonly configDigest: string;
      readonly newlyIntroducedChangedLine: readonly RuffDiagnosticRegressionEntry[];
      readonly shiftedPreExisting: readonly RuffDiagnosticRegressionEntry[];
      readonly unchangedPreExisting: readonly RuffDiagnosticRegressionEntry[];
      readonly newlyIntroducedOther: readonly RuffDiagnosticRegressionEntry[];
      readonly unmappedHead: readonly RuffDiagnosticRegressionEntry[];
      readonly resolvedFromBase: readonly RuffDiagnosticBaseEntry[];
      readonly unmappedBase: readonly RuffDiagnosticBaseEntry[];
      readonly counts: RuffDiagnosticRegressionCounts;
    }
  | {
      readonly comparable: false;
      readonly status: 'inconclusive';
      readonly reason: RuffDiagnosticInconclusiveReason;
      readonly evidenceLevel: null;
      readonly tier: 0;
      readonly newlyIntroducedChangedLine: readonly [];
      readonly shiftedPreExisting: readonly [];
      readonly unchangedPreExisting: readonly [];
      readonly newlyIntroducedOther: readonly [];
      readonly unmappedHead: readonly [];
      readonly resolvedFromBase: readonly [];
      readonly unmappedBase: readonly [];
      readonly counts: RuffDiagnosticRegressionCounts;
    };

interface NormalizedObservation {
  readonly ruleId: string;
  readonly severity: 'high' | 'medium' | 'low' | 'info';
  readonly message: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly changeMatch: ChangeMatch;
  readonly overlapsChangedLines: boolean;
}

interface ValidatedSnapshot {
  readonly status: 'complete' | 'partial' | 'failed';
  readonly provenance: {
    readonly toolName: 'ruff';
    readonly toolVersion: string;
    readonly tier: 0;
    readonly configDigest: string;
    readonly executed: boolean;
  };
  readonly reportToolVersion: string;
  readonly observations: readonly NormalizedObservation[];
}

interface IndexedFileMapping {
  readonly basePath: string;
  readonly headPath: string;
  readonly lineRanges: readonly LineRangeMapping[];
}

interface MappedBaseOccurrence {
  readonly base: NormalizedObservation;
  readonly baseOccurrenceIndex: number;
  readonly mappedPath: string;
  readonly mappedStartLine: number;
  readonly mappedEndLine: number;
  readonly shifted: boolean;
}

function invalidInput(): never {
  throw new NormalizationError('invalid_input');
}

function invalidProvenance(): never {
  throw new NormalizationError('invalid_provenance');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function boundedToken(value: unknown, maxLength: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    value.trim() !== value ||
    unsafeCharacters(value)
  ) {
    return invalidProvenance();
  }
  return value;
}

function boundedText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
    return invalidInput();
  }
  return value;
}

function compareObservations(left: NormalizedObservation, right: NormalizedObservation): number {
  return (
    compareStrings(left.path, right.path) ||
    compareStrings(left.ruleId, right.ruleId) ||
    left.startLine - right.startLine ||
    left.endLine - right.endLine ||
    compareStrings(left.severity, right.severity) ||
    compareStrings(left.message, right.message)
  );
}

function validateObservation(value: unknown): NormalizedObservation {
  if (!isPlainRecord(value)) return invalidInput();
  const obs = value as unknown as Partial<RuffDiagnosticObservation>;
  const ruleId = boundedText(obs.ruleId, MAX_RULE_ID_LENGTH);
  if (unsafeCharacters(ruleId)) return invalidInput();
  const message = boundedText(obs.message, MAX_MESSAGE_LENGTH);
  const { severity, path, startLine, endLine, changeMatch, overlapsChangedLines } = obs;
  if (
    typeof severity !== 'string' ||
    !VALID_SEVERITIES.has(severity) ||
    typeof path !== 'string' ||
    repositoryRelativePath(path, 'invalid_input') !== path ||
    !Number.isSafeInteger(startLine) ||
    !Number.isSafeInteger(endLine) ||
    startLine! < 1 ||
    endLine! < startLine! ||
    typeof changeMatch !== 'string' ||
    !VALID_CHANGE_MATCHES.has(changeMatch as ChangeMatch) ||
    typeof overlapsChangedLines !== 'boolean'
  ) {
    return invalidInput();
  }
  // Explicitly copy only normalized fields; never retain unexpected snippet or source properties.
  return {
    ruleId,
    severity: severity as NormalizedObservation['severity'],
    message,
    path,
    startLine: startLine!,
    endLine: endLine!,
    changeMatch: changeMatch as ChangeMatch,
    overlapsChangedLines,
  };
}

function validateSnapshot(value: unknown): ValidatedSnapshot {
  if (!isPlainRecord(value)) return invalidInput();
  const status = value.status;
  if (status !== 'complete' && status !== 'partial' && status !== 'failed') {
    return invalidInput();
  }

  const provenance = value.provenance;
  if (!isPlainRecord(provenance)) return invalidProvenance();
  if (provenance.toolName !== 'ruff' || provenance.tier !== 0) {
    return invalidProvenance();
  }
  if (typeof provenance.executed !== 'boolean') {
    return invalidProvenance();
  }
  const toolVersion = boundedToken(provenance.toolVersion, MAX_ID_LENGTH);
  const configDigest = boundedToken(provenance.configDigest, MAX_ID_LENGTH);

  const report = value.report;
  if (!isPlainRecord(report)) return invalidInput();
  if (
    report.format !== 'sarif-2.1.0' ||
    report.source !== 'static_tool' ||
    report.evidenceLevel !== 'static_tool' ||
    report.tier !== 0
  ) {
    return invalidProvenance();
  }
  if (!isPlainRecord(report.tool) || report.tool.name !== 'ruff') {
    return invalidProvenance();
  }
  const reportToolVersion = boundedToken(report.tool.version, MAX_ID_LENGTH);

  if (!Array.isArray(report.observations)) return invalidInput();
  if (report.observations.length > RUFF_REGRESSION_MAX_DIAGNOSTICS) {
    throw new NormalizationError('size_limit');
  }

  const observations: NormalizedObservation[] = [];
  for (let i = 0; i < report.observations.length; i++) {
    if (!Object.hasOwn(report.observations, i)) return invalidInput();
    observations.push(validateObservation(report.observations[i]));
  }
  observations.sort(compareObservations);

  return {
    status,
    provenance: {
      toolName: 'ruff',
      toolVersion,
      tier: 0,
      configDigest,
      executed: provenance.executed,
    },
    reportToolVersion,
    observations,
  };
}

function indexCorrespondence(
  correspondence: readonly MappedFileCorrespondence[],
): ReadonlyMap<string, IndexedFileMapping> {
  if (!Array.isArray(correspondence)) return invalidInput();
  if (correspondence.length > RUFF_REGRESSION_MAX_FILE_MAPPINGS) {
    throw new NormalizationError('size_limit');
  }

  const byBasePath = new Map<string, IndexedFileMapping>();
  const seenHeadPaths = new Set<string>();
  let totalLineMappings = 0;

  for (let i = 0; i < correspondence.length; i++) {
    if (!Object.hasOwn(correspondence, i)) return invalidInput();
    const entry = correspondence[i];
    if (!isPlainRecord(entry)) return invalidInput();

    const { basePath, headPath, lineRanges } = entry;
    if (
      typeof basePath !== 'string' ||
      repositoryRelativePath(basePath, 'invalid_input') !== basePath ||
      typeof headPath !== 'string' ||
      repositoryRelativePath(headPath, 'invalid_input') !== headPath ||
      byBasePath.has(basePath) ||
      seenHeadPaths.has(headPath) ||
      !Array.isArray(lineRanges)
    ) {
      return invalidInput();
    }
    seenHeadPaths.add(headPath);

    totalLineMappings += lineRanges.length;
    if (totalLineMappings > RUFF_REGRESSION_MAX_LINE_MAPPINGS) {
      throw new NormalizationError('size_limit');
    }

    const validatedRanges: LineRangeMapping[] = [];
    for (let j = 0; j < lineRanges.length; j++) {
      if (!Object.hasOwn(lineRanges, j)) return invalidInput();
      const range = lineRanges[j];
      if (!isPlainRecord(range)) return invalidInput();
      const { baseStart, baseEnd, headStart, headEnd } = range;
      if (
        !Number.isSafeInteger(baseStart) ||
        !Number.isSafeInteger(baseEnd) ||
        !Number.isSafeInteger(headStart) ||
        !Number.isSafeInteger(headEnd) ||
        (baseStart as number) < 1 ||
        (baseEnd as number) < (baseStart as number) ||
        (headStart as number) < 1 ||
        (headEnd as number) < (headStart as number) ||
        (baseEnd as number) - (baseStart as number) !== (headEnd as number) - (headStart as number)
      ) {
        return invalidInput();
      }
      validatedRanges.push({
        baseStart: baseStart as number,
        baseEnd: baseEnd as number,
        headStart: headStart as number,
        headEnd: headEnd as number,
      });
    }

    // Ensure base ranges are strictly disjoint.
    validatedRanges.sort((left, right) => left.baseStart - right.baseStart);
    for (let j = 1; j < validatedRanges.length; j++) {
      if (validatedRanges[j]!.baseStart <= validatedRanges[j - 1]!.baseEnd) {
        return invalidInput();
      }
    }

    // Ensure head ranges are strictly disjoint (1-to-1 correspondence).
    const byHead = [...validatedRanges].sort((left, right) => left.headStart - right.headStart);
    for (let j = 1; j < byHead.length; j++) {
      if (byHead[j]!.headStart <= byHead[j - 1]!.headEnd) {
        return invalidInput();
      }
    }

    byBasePath.set(basePath, { basePath, headPath, lineRanges: validatedRanges });
  }

  return byBasePath;
}

function mapBaseRange(
  mapping: IndexedFileMapping | undefined,
  startLine: number,
  endLine: number,
): { mappedPath: string; mappedStartLine: number; mappedEndLine: number } | null {
  if (!mapping) return null;
  const ranges = mapping.lineRanges;
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle]!;
    if (startLine < range.baseStart) {
      high = middle - 1;
    } else if (startLine > range.baseEnd) {
      low = middle + 1;
    } else {
      // Only map when the full inclusive diagnostic range falls inside one contiguous mapping.
      if (endLine > range.baseEnd) return null;
      const offset = range.headStart - range.baseStart;
      return {
        mappedPath: mapping.headPath,
        mappedStartLine: startLine + offset,
        mappedEndLine: endLine + offset,
      };
    }
  }
  return null;
}

function locationKey(path: string, ruleId: string, startLine: number, endLine: number): string {
  return JSON.stringify([path, ruleId, startLine, endLine]);
}

const EMPTY_COUNTS: RuffDiagnosticRegressionCounts = Object.freeze({
  newlyIntroducedChangedLine: 0,
  shiftedPreExisting: 0,
  unchangedPreExisting: 0,
  newlyIntroducedOther: 0,
  unmappedHead: 0,
  resolvedFromBase: 0,
  unmappedBase: 0,
});

const EMPTY_LIST: readonly [] = Object.freeze([]);

function inconclusive(reason: RuffDiagnosticInconclusiveReason): RuffDiagnosticRegressionResult {
  return Object.freeze({
    comparable: false,
    status: 'inconclusive',
    reason,
    evidenceLevel: null,
    tier: 0,
    newlyIntroducedChangedLine: EMPTY_LIST,
    shiftedPreExisting: EMPTY_LIST,
    unchangedPreExisting: EMPTY_LIST,
    newlyIntroducedOther: EMPTY_LIST,
    unmappedHead: EMPTY_LIST,
    resolvedFromBase: EMPTY_LIST,
    unmappedBase: EMPTY_LIST,
    counts: EMPTY_COUNTS,
  });
}

function freezeBaseEntry(
  status: RuffDiagnosticBaseEntry['status'],
  obs: NormalizedObservation,
  occurrenceIndex: number,
): RuffDiagnosticBaseEntry {
  return Object.freeze({
    status,
    ruleId: obs.ruleId,
    severity: obs.severity,
    message: obs.message,
    path: obs.path,
    startLine: obs.startLine,
    endLine: obs.endLine,
    occurrenceIndex,
  });
}

/**
 * Compares normalized Ruff findings from `ruff-change-evidence` across base and
 * head snapshots using trusted 1-to-1 file/line correspondence. Matches by
 * `(mappedPath, ruleId, mappedStartLine, mappedEndLine)` with multiplicity so
 * duplicates are counted accurately, file renames stay stable, and newly
 * introduced changed-line diagnostics are separated from shifted pre-existing
 * ones.
 *
 * Partial, failed, unexecuted, or provenance-mismatched snapshots always return
 * an inconclusive result without a `static_tool` claim. No empty or zero result
 * implies whole-file cleanliness or that tests ran.
 */
export function compareRuffDiagnosticRegressions(input: {
  readonly base: RuffDiagnosticSnapshot;
  readonly head: RuffDiagnosticSnapshot;
  readonly correspondence: readonly MappedFileCorrespondence[];
}): RuffDiagnosticRegressionResult {
  if (!isPlainRecord(input)) return invalidInput();

  const base = validateSnapshot(input.base);
  const head = validateSnapshot(input.head);
  const fileMap = indexCorrespondence(input.correspondence);

  if (base.status === 'failed' || head.status === 'failed') {
    return inconclusive('failed_report');
  }
  if (base.status === 'partial' || head.status === 'partial') {
    return inconclusive('partial_report');
  }
  if (!base.provenance.executed || !head.provenance.executed) {
    return inconclusive('not_executed');
  }
  if (
    base.reportToolVersion !== base.provenance.toolVersion ||
    head.reportToolVersion !== head.provenance.toolVersion
  ) {
    return inconclusive('report_provenance_mismatch');
  }
  if (
    base.provenance.toolVersion !== head.provenance.toolVersion ||
    base.provenance.configDigest !== head.provenance.configDigest
  ) {
    return inconclusive('provenance_mismatch');
  }

  // Assign deterministic 1-based occurrence indices per base (path, ruleId, startLine, endLine)
  // and bucket mapped base observations by their mapped head key.
  const baseOccurrenceCounts = new Map<string, number>();
  const baseBuckets = new Map<string, MappedBaseOccurrence[]>();
  const unmappedBase: RuffDiagnosticBaseEntry[] = [];

  for (const obs of base.observations) {
    const rawKey = locationKey(obs.path, obs.ruleId, obs.startLine, obs.endLine);
    const occurrenceIndex = (baseOccurrenceCounts.get(rawKey) ?? 0) + 1;
    baseOccurrenceCounts.set(rawKey, occurrenceIndex);

    const mapped = mapBaseRange(fileMap.get(obs.path), obs.startLine, obs.endLine);
    if (!mapped) {
      unmappedBase.push(freezeBaseEntry('unmapped_base', obs, occurrenceIndex));
      continue;
    }

    const mappedKey = locationKey(
      mapped.mappedPath,
      obs.ruleId,
      mapped.mappedStartLine,
      mapped.mappedEndLine,
    );
    const shifted =
      mapped.mappedPath !== obs.path ||
      mapped.mappedStartLine !== obs.startLine ||
      mapped.mappedEndLine !== obs.endLine;

    let bucket = baseBuckets.get(mappedKey);
    if (!bucket) {
      bucket = [];
      baseBuckets.set(mappedKey, bucket);
    }
    bucket.push({
      base: obs,
      baseOccurrenceIndex: occurrenceIndex,
      mappedPath: mapped.mappedPath,
      mappedStartLine: mapped.mappedStartLine,
      mappedEndLine: mapped.mappedEndLine,
      shifted,
    });
  }

  const headOccurrenceCounts = new Map<string, number>();
  const bucketOffsets = new Map<string, number>();

  const newlyIntroducedChangedLine: RuffDiagnosticRegressionEntry[] = [];
  const shiftedPreExisting: RuffDiagnosticRegressionEntry[] = [];
  const unchangedPreExisting: RuffDiagnosticRegressionEntry[] = [];
  const newlyIntroducedOther: RuffDiagnosticRegressionEntry[] = [];
  const unmappedHead: RuffDiagnosticRegressionEntry[] = [];

  for (const obs of head.observations) {
    const key = locationKey(obs.path, obs.ruleId, obs.startLine, obs.endLine);
    const occurrenceIndex = (headOccurrenceCounts.get(key) ?? 0) + 1;
    headOccurrenceCounts.set(key, occurrenceIndex);

    const bucket = baseBuckets.get(key);
    const offset = bucketOffsets.get(key) ?? 0;

    if (bucket && offset < bucket.length) {
      const matched = bucket[offset]!;
      bucketOffsets.set(key, offset + 1);
      if (matched.shifted) {
        shiftedPreExisting.push(
          Object.freeze({
            status: 'shifted_pre_existing',
            ruleId: obs.ruleId,
            severity: obs.severity,
            message: obs.message,
            path: obs.path,
            startLine: obs.startLine,
            endLine: obs.endLine,
            occurrenceIndex,
            changeMatch: obs.changeMatch,
            overlapsChangedLines: obs.overlapsChangedLines,
            basePath: matched.base.path,
            baseStartLine: matched.base.startLine,
            baseEndLine: matched.base.endLine,
          }),
        );
      } else {
        unchangedPreExisting.push(
          Object.freeze({
            status: 'unchanged_pre_existing',
            ruleId: obs.ruleId,
            severity: obs.severity,
            message: obs.message,
            path: obs.path,
            startLine: obs.startLine,
            endLine: obs.endLine,
            occurrenceIndex,
            changeMatch: obs.changeMatch,
            overlapsChangedLines: obs.overlapsChangedLines,
            basePath: matched.base.path,
            baseStartLine: matched.base.startLine,
            baseEndLine: matched.base.endLine,
          }),
        );
      }
      continue;
    }

    if (obs.changeMatch === 'changed_line' || obs.overlapsChangedLines) {
      newlyIntroducedChangedLine.push(
        Object.freeze({
          status: 'newly_introduced_changed_line',
          ruleId: obs.ruleId,
          severity: obs.severity,
          message: obs.message,
          path: obs.path,
          startLine: obs.startLine,
          endLine: obs.endLine,
          occurrenceIndex,
          changeMatch: obs.changeMatch,
          overlapsChangedLines: obs.overlapsChangedLines,
        }),
      );
    } else if (obs.changeMatch === 'unmapped') {
      unmappedHead.push(
        Object.freeze({
          status: 'unmapped_head',
          ruleId: obs.ruleId,
          severity: obs.severity,
          message: obs.message,
          path: obs.path,
          startLine: obs.startLine,
          endLine: obs.endLine,
          occurrenceIndex,
          changeMatch: obs.changeMatch,
          overlapsChangedLines: obs.overlapsChangedLines,
        }),
      );
    } else {
      newlyIntroducedOther.push(
        Object.freeze({
          status: 'newly_introduced_other',
          ruleId: obs.ruleId,
          severity: obs.severity,
          message: obs.message,
          path: obs.path,
          startLine: obs.startLine,
          endLine: obs.endLine,
          occurrenceIndex,
          changeMatch: obs.changeMatch,
          overlapsChangedLines: obs.overlapsChangedLines,
        }),
      );
    }
  }

  const resolvedFromBase: RuffDiagnosticBaseEntry[] = [];
  for (const [key, bucket] of baseBuckets) {
    const startOffset = bucketOffsets.get(key) ?? 0;
    for (let i = startOffset; i < bucket.length; i++) {
      const entry = bucket[i]!;
      resolvedFromBase.push(
        freezeBaseEntry('resolved_from_base', entry.base, entry.baseOccurrenceIndex),
      );
    }
  }

  resolvedFromBase.sort(
    (left, right) =>
      compareStrings(left.path, right.path) ||
      compareStrings(left.ruleId, right.ruleId) ||
      left.startLine - right.startLine ||
      left.endLine - right.endLine ||
      left.occurrenceIndex - right.occurrenceIndex,
  );

  return Object.freeze({
    comparable: true,
    status: 'compared',
    evidenceLevel: 'static_tool',
    evidenceCeiling: 'static_tool',
    tier: 0,
    tool: Object.freeze({ name: 'ruff', version: head.provenance.toolVersion }),
    configDigest: head.provenance.configDigest,
    newlyIntroducedChangedLine: Object.freeze(newlyIntroducedChangedLine),
    shiftedPreExisting: Object.freeze(shiftedPreExisting),
    unchangedPreExisting: Object.freeze(unchangedPreExisting),
    newlyIntroducedOther: Object.freeze(newlyIntroducedOther),
    unmappedHead: Object.freeze(unmappedHead),
    resolvedFromBase: Object.freeze(resolvedFromBase),
    unmappedBase: Object.freeze(unmappedBase),
    counts: Object.freeze({
      newlyIntroducedChangedLine: newlyIntroducedChangedLine.length,
      shiftedPreExisting: shiftedPreExisting.length,
      unchangedPreExisting: unchangedPreExisting.length,
      newlyIntroducedOther: newlyIntroducedOther.length,
      unmappedHead: unmappedHead.length,
      resolvedFromBase: resolvedFromBase.length,
      unmappedBase: unmappedBase.length,
    }),
  });
}
