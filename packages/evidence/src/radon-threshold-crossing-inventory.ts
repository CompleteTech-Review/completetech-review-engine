import { repositoryRelativePath } from './changed-lines.js';
import type { RadonComplexityObservation } from './radon-complexity-evidence.js';
import { unsafeCharacters } from './sarif.js';

export const RADON_THRESHOLD_CROSSING_INVENTORY_VERSION = '1.0.0';
const FILE_LIMIT = 5000;
const OBSERVATION_LIMIT = 100_000;
const MAX_SCORE = 1_000_000;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:\.post\d+)?$/u;

/** A caller-decoded Radon observation paired with a trusted matching function identity. */
export interface RadonIdentifiedObservation extends RadonComplexityObservation {
  readonly id: string;
}

export type RadonInventoryFileReport =
  | {
      readonly path: string;
      readonly status: 'measured';
      readonly observations: readonly RadonIdentifiedObservation[];
    }
  | { readonly path: string; readonly status: 'parsing_error'; readonly error: string };

export interface RadonThresholdCrossingSnapshot {
  /** Radon version authenticated and pinned by the caller. */
  readonly radonVersion: string;
  readonly reviewedFiles: readonly string[];
  /** Must contain exactly one outcome for every reviewed file. */
  readonly reports: readonly RadonInventoryFileReport[];
}

export interface RadonThresholdCrossingInput {
  readonly threshold: number;
  readonly before: RadonThresholdCrossingSnapshot;
  readonly after: RadonThresholdCrossingSnapshot;
}

export interface RadonFunctionCoordinate {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly complexity: number;
}

export interface RadonThresholdCrossing {
  readonly id: string;
  readonly before: RadonFunctionCoordinate;
  readonly after: RadonFunctionCoordinate;
  readonly delta: number;
  readonly movedFile: boolean;
}

export interface RadonUnmeasuredFile {
  readonly path: string;
  readonly error: string;
}

export interface RadonThresholdCrossingCounts {
  readonly beforeAboveThreshold: number;
  readonly afterAboveThreshold: number;
  readonly netChange: number;
  readonly retainedAboveThreshold: number;
  readonly crossedUp: number;
  readonly crossedDown: number;
  readonly addedAboveThreshold: number;
  readonly removedAboveThreshold: number;
  readonly unresolvedBeforeOnlyAboveThreshold: number;
  readonly unresolvedAfterOnlyAboveThreshold: number;
  readonly beforeReconciled: boolean;
  readonly afterReconciled: boolean;
}

export interface RadonThresholdCrossingInventory {
  readonly validatorVersion: typeof RADON_THRESHOLD_CROSSING_INVENTORY_VERSION;
  readonly status: 'complete' | 'partial';
  readonly tool: { readonly name: 'radon'; readonly version: string };
  readonly threshold: number;
  readonly evidenceLevel: 'static_tool';
  readonly counts: RadonThresholdCrossingCounts;
  readonly crossedUp: readonly RadonThresholdCrossing[];
  readonly crossedDown: readonly RadonThresholdCrossing[];
  readonly addedAboveThreshold: readonly RadonFunctionCoordinate[];
  readonly removedAboveThreshold: readonly RadonFunctionCoordinate[];
  readonly unresolved: {
    readonly beforeOnlyAboveThreshold: readonly RadonFunctionCoordinate[];
    readonly afterOnlyAboveThreshold: readonly RadonFunctionCoordinate[];
  };
  readonly measuredFiles: {
    readonly before: readonly string[];
    readonly after: readonly string[];
  };
  readonly unmeasuredFiles: {
    readonly before: readonly RadonUnmeasuredFile[];
    readonly after: readonly RadonUnmeasuredFile[];
  };
}

interface ValidatedSnapshot {
  readonly radonVersion: string;
  readonly measuredFiles: readonly string[];
  readonly unmeasuredFiles: readonly RadonUnmeasuredFile[];
  readonly unmeasuredPaths: ReadonlySet<string>;
  readonly observationsById: ReadonlyMap<string, RadonFunctionCoordinate>;
}

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function invalid(): never {
  throw new Error('invalid Radon threshold crossing inventory');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validBoundedString(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= maxLength &&
    value.trim() === value &&
    !unsafeCharacters(value)
  );
}

function validRadonVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    VERSION_PATTERN.test(value) &&
    !unsafeCharacters(value)
  );
}

function validateSnapshot(snapshot: unknown): ValidatedSnapshot {
  if (!isPlainRecord(snapshot)) return invalid();
  const { radonVersion, reviewedFiles, reports } = snapshot;
  if (
    !validRadonVersion(radonVersion) ||
    !Array.isArray(reviewedFiles) ||
    reviewedFiles.length === 0 ||
    reviewedFiles.length > FILE_LIMIT ||
    !Array.isArray(reports) ||
    reports.length !== reviewedFiles.length
  )
    return invalid();

  const reviewed = new Set<string>();
  for (let i = 0; i < reviewedFiles.length; i++) {
    if (!Object.hasOwn(reviewedFiles, i)) return invalid();
    const path = reviewedFiles[i];
    if (
      typeof path !== 'string' ||
      repositoryRelativePath(path, 'invalid_input') !== path ||
      reviewed.has(path)
    )
      return invalid();
    reviewed.add(path);
  }

  const reportByPath = new Map<string, RadonInventoryFileReport>();
  const observationsById = new Map<string, RadonFunctionCoordinate>();
  let observationCount = 0;

  for (let i = 0; i < reports.length; i++) {
    if (!Object.hasOwn(reports, i)) return invalid();
    const report = reports[i];
    if (
      !isPlainRecord(report) ||
      typeof report.path !== 'string' ||
      repositoryRelativePath(report.path, 'invalid_input') !== report.path ||
      !reviewed.has(report.path) ||
      reportByPath.has(report.path)
    )
      return invalid();

    if (report.status === 'parsing_error') {
      if (
        typeof report.error !== 'string' ||
        report.error.length < 1 ||
        report.error.length > 2000 ||
        unsafeCharacters(report.error)
      )
        return invalid();
      reportByPath.set(report.path, {
        path: report.path,
        status: 'parsing_error',
        error: report.error,
      });
    } else if (report.status === 'measured') {
      if (!Array.isArray(report.observations)) return invalid();
      observationCount += report.observations.length;
      if (observationCount > OBSERVATION_LIMIT) return invalid();
      const validatedObservations: RadonIdentifiedObservation[] = [];
      for (let j = 0; j < report.observations.length; j++) {
        if (!Object.hasOwn(report.observations, j)) return invalid();
        const observation = report.observations[j];
        if (
          !isPlainRecord(observation) ||
          !validBoundedString(observation.id, 512) ||
          observationsById.has(observation.id) ||
          !validBoundedString(observation.name, 512) ||
          !Number.isSafeInteger(observation.line) ||
          (observation.line as number) < 1 ||
          !Number.isSafeInteger(observation.column) ||
          (observation.column as number) < 0 ||
          !Number.isSafeInteger(observation.endLine) ||
          (observation.endLine as number) < (observation.line as number) ||
          !Number.isSafeInteger(observation.endColumn) ||
          (observation.endColumn as number) < 0 ||
          ((observation.endLine as number) === (observation.line as number) &&
            (observation.endColumn as number) < (observation.column as number)) ||
          !Number.isSafeInteger(observation.complexity) ||
          (observation.complexity as number) < 0 ||
          (observation.complexity as number) > MAX_SCORE
        )
          return invalid();

        const coord: RadonFunctionCoordinate = Object.freeze({
          id: observation.id,
          path: report.path,
          name: observation.name,
          line: observation.line as number,
          column: observation.column as number,
          endLine: observation.endLine as number,
          endColumn: observation.endColumn as number,
          complexity: observation.complexity as number,
        });
        observationsById.set(coord.id, coord);
        validatedObservations.push(coord);
      }
      reportByPath.set(report.path, {
        path: report.path,
        status: 'measured',
        observations: validatedObservations,
      });
    } else return invalid();
  }

  if (reportByPath.size !== reviewed.size) return invalid();

  const measuredFiles: string[] = [];
  const unmeasuredFiles: RadonUnmeasuredFile[] = [];
  const unmeasuredPaths = new Set<string>();
  for (const path of [...reviewed].sort(compareStrings)) {
    const report = reportByPath.get(path)!;
    if (report.status === 'parsing_error') {
      unmeasuredFiles.push(Object.freeze({ path, error: report.error }));
      unmeasuredPaths.add(path);
    } else {
      measuredFiles.push(path);
    }
  }

  return {
    radonVersion,
    measuredFiles: Object.freeze(measuredFiles),
    unmeasuredFiles: Object.freeze(unmeasuredFiles),
    unmeasuredPaths,
    observationsById,
  };
}

/**
 * Partitions changes in functions exceeding a caller-supplied Radon threshold between two
 * bounded, caller-decoded snapshots using trusted matching function identities.
 * It never parses source, runs Radon, or classifies rank bands.
 */
export function buildRadonThresholdCrossingInventory(
  input: RadonThresholdCrossingInput,
): RadonThresholdCrossingInventory {
  if (!isPlainRecord(input)) return invalid();
  const { threshold, before: rawBefore, after: rawAfter } = input;
  if (!Number.isSafeInteger(threshold) || threshold < 0 || threshold > MAX_SCORE) return invalid();

  const before = validateSnapshot(rawBefore);
  const after = validateSnapshot(rawAfter);

  if (before.radonVersion !== after.radonVersion) {
    throw new Error('incompatible Radon tool versions');
  }

  const crossedUp: RadonThresholdCrossing[] = [];
  const crossedDown: RadonThresholdCrossing[] = [];
  const addedAboveThreshold: RadonFunctionCoordinate[] = [];
  const removedAboveThreshold: RadonFunctionCoordinate[] = [];
  const beforeOnlyUnresolved: RadonFunctionCoordinate[] = [];
  const afterOnlyUnresolved: RadonFunctionCoordinate[] = [];

  let beforeAboveThreshold = 0;
  let afterAboveThreshold = 0;
  let retainedAboveThreshold = 0;

  const sortedBeforeIds = [...before.observationsById.keys()].sort(compareStrings);
  for (const id of sortedBeforeIds) {
    const beforeEntry = before.observationsById.get(id)!;
    const wasAbove = beforeEntry.complexity > threshold;
    if (wasAbove) beforeAboveThreshold += 1;

    const afterEntry = after.observationsById.get(id);
    if (afterEntry) {
      const isAbove = afterEntry.complexity > threshold;
      if (wasAbove && isAbove) {
        retainedAboveThreshold += 1;
      } else if (!wasAbove && isAbove) {
        crossedUp.push(
          Object.freeze({
            id,
            before: beforeEntry,
            after: afterEntry,
            delta: afterEntry.complexity - beforeEntry.complexity,
            movedFile: beforeEntry.path !== afterEntry.path,
          }),
        );
      } else if (wasAbove && !isAbove) {
        crossedDown.push(
          Object.freeze({
            id,
            before: beforeEntry,
            after: afterEntry,
            delta: afterEntry.complexity - beforeEntry.complexity,
            movedFile: beforeEntry.path !== afterEntry.path,
          }),
        );
      }
    } else if (wasAbove) {
      if (after.unmeasuredPaths.has(beforeEntry.path)) {
        beforeOnlyUnresolved.push(beforeEntry);
      } else {
        removedAboveThreshold.push(beforeEntry);
      }
    }
  }

  const sortedAfterIds = [...after.observationsById.keys()].sort(compareStrings);
  for (const id of sortedAfterIds) {
    const afterEntry = after.observationsById.get(id)!;
    const isAbove = afterEntry.complexity > threshold;
    if (!isAbove) continue;
    afterAboveThreshold += 1;
    if (before.observationsById.has(id)) continue;

    if (before.unmeasuredPaths.has(afterEntry.path)) {
      afterOnlyUnresolved.push(afterEntry);
    } else {
      addedAboveThreshold.push(afterEntry);
    }
  }

  const hasUnmeasured = before.unmeasuredFiles.length > 0 || after.unmeasuredFiles.length > 0;
  const beforeReconciled =
    beforeAboveThreshold ===
    retainedAboveThreshold +
      crossedDown.length +
      removedAboveThreshold.length +
      beforeOnlyUnresolved.length;
  const afterReconciled =
    afterAboveThreshold ===
    retainedAboveThreshold +
      crossedUp.length +
      addedAboveThreshold.length +
      afterOnlyUnresolved.length;

  return Object.freeze({
    validatorVersion: RADON_THRESHOLD_CROSSING_INVENTORY_VERSION,
    status: hasUnmeasured ? 'partial' : 'complete',
    tool: Object.freeze({ name: 'radon', version: before.radonVersion }),
    threshold,
    evidenceLevel: 'static_tool',
    counts: Object.freeze({
      beforeAboveThreshold,
      afterAboveThreshold,
      netChange: afterAboveThreshold - beforeAboveThreshold,
      retainedAboveThreshold,
      crossedUp: crossedUp.length,
      crossedDown: crossedDown.length,
      addedAboveThreshold: addedAboveThreshold.length,
      removedAboveThreshold: removedAboveThreshold.length,
      unresolvedBeforeOnlyAboveThreshold: beforeOnlyUnresolved.length,
      unresolvedAfterOnlyAboveThreshold: afterOnlyUnresolved.length,
      beforeReconciled,
      afterReconciled,
    }),
    crossedUp: Object.freeze(crossedUp),
    crossedDown: Object.freeze(crossedDown),
    addedAboveThreshold: Object.freeze(addedAboveThreshold),
    removedAboveThreshold: Object.freeze(removedAboveThreshold),
    unresolved: Object.freeze({
      beforeOnlyAboveThreshold: Object.freeze(beforeOnlyUnresolved),
      afterOnlyAboveThreshold: Object.freeze(afterOnlyUnresolved),
    }),
    measuredFiles: Object.freeze({
      before: before.measuredFiles,
      after: after.measuredFiles,
    }),
    unmeasuredFiles: Object.freeze({
      before: before.unmeasuredFiles,
      after: after.unmeasuredFiles,
    }),
  });
}
