import {
  type RadonComplexityObservation,
  type RadonFileReport,
} from './radon-complexity-evidence.js';

export const RADON_MEASUREMENT_COVERAGE_VERSION = '1.0.0';
const INVENTORY_LIMIT = 20_000;
const OBSERVATION_LIMIT = 100_000;
const PATH_PATTERN = /^[A-Za-z0-9_@./-]+$/u;
const IDENTITY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/u;

export interface RadonExpectedFunction {
  readonly path: string;
  /** Fully qualified dotted identity, including every containing class/function. */
  readonly qualifiedName: string;
  readonly status: 'retained' | 'removed';
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}

export interface RadonSourceReference {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}

export interface RadonMeasurementCoverageInput {
  readonly expectedRadonVersion: string;
  /** Version attached to the normalized report by the caller. */
  readonly radonVersion: string;
  readonly threshold: number;
  readonly inventory: readonly RadonExpectedFunction[];
  readonly reports: readonly RadonFileReport[];
}

export type RadonMeasurementStatus =
  'measured' | 'below_threshold' | 'absent_measurement' | 'removed' | 'parsing_error';

export interface RadonFunctionMeasurement {
  readonly path: string;
  readonly qualifiedName: string;
  readonly status: RadonMeasurementStatus;
  readonly expectedSource: RadonSourceReference;
  readonly observedSource: RadonSourceReference | null;
  readonly complexity: number | null;
  readonly threshold: number;
  readonly toolVersion: string;
  readonly error: string | null;
}

function validPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length <= 1024 &&
    path.trim() === path &&
    PATH_PATTERN.test(path) &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validSpan(value: {
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}): boolean {
  return (
    Number.isSafeInteger(value.line) &&
    value.line > 0 &&
    Number.isSafeInteger(value.column) &&
    value.column >= 0 &&
    Number.isSafeInteger(value.endLine) &&
    value.endLine >= value.line &&
    Number.isSafeInteger(value.endColumn) &&
    value.endColumn >= 0 &&
    (value.endLine !== value.line || value.endColumn >= value.column)
  );
}

function source(
  path: string,
  span: Pick<RadonComplexityObservation, 'line' | 'column' | 'endLine' | 'endColumn'>,
): RadonSourceReference {
  return Object.freeze({
    path,
    line: span.line,
    column: span.column,
    endLine: span.endLine,
    endColumn: span.endColumn,
  });
}

/** Compares bounded caller inventories with normalized Radon reports; it never parses source. */
export function projectRadonMeasurementCoverage(input: RadonMeasurementCoverageInput): {
  readonly validatorVersion: typeof RADON_MEASUREMENT_COVERAGE_VERSION;
  readonly tool: { readonly name: 'radon'; readonly version: string };
  readonly threshold: number;
  readonly functions: readonly RadonFunctionMeasurement[];
} {
  const invalid = (): never => {
    throw new Error('invalid Radon measurement coverage');
  };
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    typeof input.expectedRadonVersion !== 'string' ||
    !/^\d+\.\d+\.\d+(?:\.post\d+)?$/u.test(input.expectedRadonVersion) ||
    typeof input.radonVersion !== 'string' ||
    !/^\d+\.\d+\.\d+(?:\.post\d+)?$/u.test(input.radonVersion) ||
    input.radonVersion !== input.expectedRadonVersion ||
    !Number.isSafeInteger(input.threshold) ||
    input.threshold < 0 ||
    input.threshold > 1_000_000 ||
    !Array.isArray(input.inventory) ||
    input.inventory.length > INVENTORY_LIMIT ||
    !Array.isArray(input.reports) ||
    input.reports.length > INVENTORY_LIMIT
  )
    return invalid();

  const expected = new Map<string, RadonExpectedFunction>();
  for (const entry of input.inventory) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !validPath(entry.path) ||
      typeof entry.qualifiedName !== 'string' ||
      entry.qualifiedName.length > 512 ||
      !IDENTITY_PATTERN.test(entry.qualifiedName) ||
      (entry.status !== 'retained' && entry.status !== 'removed') ||
      !validSpan(entry)
    )
      return invalid();
    const key = `${entry.path}\0${entry.qualifiedName}`;
    if (expected.has(key)) return invalid();
    expected.set(key, entry);
  }

  const reports = new Map<string, RadonFileReport>();
  let observationCount = 0;
  for (const report of input.reports) {
    if (
      !report ||
      typeof report !== 'object' ||
      Array.isArray(report) ||
      !validPath(report.path) ||
      reports.has(report.path)
    )
      return invalid();
    if (report.status === 'measured') {
      if (!Array.isArray(report.observations)) return invalid();
      observationCount += report.observations.length;
      if (observationCount > OBSERVATION_LIMIT) return invalid();
      const names = new Set<string>();
      for (const observation of report.observations) {
        if (
          !observation ||
          typeof observation !== 'object' ||
          typeof observation.name !== 'string' ||
          !IDENTITY_PATTERN.test(observation.name) ||
          !validSpan(observation) ||
          !Number.isSafeInteger(observation.complexity) ||
          observation.complexity < 0 ||
          observation.complexity > 1_000_000 ||
          names.has(observation.name)
        )
          return invalid();
        names.add(observation.name);
      }
    } else if (
      report.status !== 'parsing_error' ||
      typeof report.error !== 'string' ||
      report.error.length < 1 ||
      report.error.length > 2000
    )
      return invalid();
    reports.set(report.path, report);
  }

  const functions: RadonFunctionMeasurement[] = [];
  for (const entry of [...expected.values()].sort(
    (a, b) => a.path.localeCompare(b.path) || a.qualifiedName.localeCompare(b.qualifiedName),
  )) {
    const report = reports.get(entry.path);
    const expectedSource = source(entry.path, entry);
    const base = {
      path: entry.path,
      qualifiedName: entry.qualifiedName,
      expectedSource,
      threshold: input.threshold,
      toolVersion: input.expectedRadonVersion,
    } as const;
    if (entry.status === 'removed') {
      functions.push({
        ...base,
        status: 'removed',
        observedSource: null,
        complexity: null,
        error: null,
      });
      continue;
    }
    if (!report) {
      functions.push({
        ...base,
        status: 'absent_measurement',
        observedSource: null,
        complexity: null,
        error: null,
      });
      continue;
    }
    if (report.status === 'parsing_error') {
      functions.push({
        ...base,
        status: 'parsing_error',
        observedSource: null,
        complexity: null,
        error: report.error,
      });
      continue;
    }
    const observation = report.observations.find(({ name }) => name === entry.qualifiedName);
    if (!observation) {
      functions.push({
        ...base,
        status: 'absent_measurement',
        observedSource: null,
        complexity: null,
        error: null,
      });
      continue;
    }
    functions.push({
      ...base,
      status: observation.complexity <= input.threshold ? 'below_threshold' : 'measured',
      observedSource: source(entry.path, observation),
      complexity: observation.complexity,
      error: null,
    });
  }
  return Object.freeze({
    validatorVersion: RADON_MEASUREMENT_COVERAGE_VERSION,
    tool: Object.freeze({ name: 'radon', version: input.expectedRadonVersion }),
    threshold: input.threshold,
    functions: Object.freeze(functions.map((entry) => Object.freeze(entry))),
  });
}
