import { evaluationDocumentDigest } from '@ctr/db';
import { isProxy } from 'node:util/types';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import type { DisciplineCaseAssignment } from './discipline-corpus-metrics.js';

export interface SnapshotArrayBounds {
  readonly minLength?: number;
  readonly maxLength?: number;
}

/**
 * Ensures a caller-supplied top-level input is a plain, non-array, non-Proxy
 * object with no symbol own keys.
 */
export function assertDisciplineInputObject(
  value: unknown,
  errorMessage: string,
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || isProxy(value)) {
    throw new Error(errorMessage);
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (
    (proto !== Object.prototype && proto !== null) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  ) {
    throw new Error(errorMessage);
  }
  return value as Record<string, unknown>;
}

/**
 * Reads an own enumerable data property without invoking getters or reading
 * inherited properties.
 */
export function readOwnEnumerableDataProperty(
  target: object,
  key: string,
  errorMessage: string,
): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
    throw new Error(errorMessage);
  }
  return descriptor.value;
}

/**
 * Validates a single value with the canonical evaluation document encoder
 * (rejecting proxies, accessors, non-JSON values, and per-document limit
 * violations) and returns a detached plain JSON clone.
 */
export function snapshotDisciplineMeasurementValue<T>(value: unknown): T {
  evaluationDocumentDigest(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Captures a dense, non-Proxy array with no extra own named or symbol keys
 * (including custom own Symbol.iterator), validating each entry independently
 * so large valid batches retain existing per-entry limits without imposing a
 * single-document limit across the whole collection.
 */
export function snapshotDisciplineMeasurementArray<T>(
  value: unknown,
  errorMessage: string,
  bounds?: SnapshotArrayBounds,
): T[] {
  if (
    !Array.isArray(value) ||
    isProxy(value) ||
    (bounds?.minLength !== undefined && value.length < bounds.minLength) ||
    (bounds?.maxLength !== undefined && value.length > bounds.maxLength) ||
    Object.getOwnPropertyNames(value).length !== value.length + 1 ||
    Object.keys(value).length !== value.length ||
    Object.keys(value).some((key, index) => key !== String(index)) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  ) {
    throw new Error(errorMessage);
  }

  const snapshot: T[] = [];
  for (let index = 0; index < value.length; index++) {
    const entry = readOwnEnumerableDataProperty(value, String(index), errorMessage);
    snapshot.push(snapshotDisciplineMeasurementValue<T>(entry));
  }
  return snapshot;
}

/**
 * Captures the assignments and PR mappings shared by the discipline cost and
 * first-review reports once before downstream validation and grouping.
 */
export function snapshotDisciplineCommonInputs(
  rawAssignments: unknown,
  rawMappings: unknown,
  options: {
    readonly assignmentsError: string;
    readonly assignmentsBounds?: SnapshotArrayBounds;
    readonly mappingsError: string;
    readonly mappingsBounds?: SnapshotArrayBounds;
  },
): {
  readonly assignments: DisciplineCaseAssignment[];
  readonly mappings: EvaluationCasePullRequestMapping[];
} {
  const assignments = snapshotDisciplineMeasurementArray<DisciplineCaseAssignment>(
    rawAssignments,
    options.assignmentsError,
    options.assignmentsBounds,
  );
  const mappings = snapshotDisciplineMeasurementArray<EvaluationCasePullRequestMapping>(
    rawMappings,
    options.mappingsError,
    options.mappingsBounds,
  );
  return { assignments, mappings };
}
