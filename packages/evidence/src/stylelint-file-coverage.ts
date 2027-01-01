import { repositoryRelativePath } from './changed-lines.js';

export const STYLELINT_FILE_COVERAGE_VERSION = '1.0.0' as const;

const MAX_FILES = 1_000;
const MAX_PATH_LENGTH = 512;

export interface StylelintRunPin {
  readonly runId: string;
  readonly tool: 'stylelint';
  readonly toolVersion: string;
  readonly tier: 0;
}

export interface StylelintFileObservation extends StylelintRunPin {
  readonly path: string;
  readonly status: 'completed' | 'parse_failure' | 'skipped';
  readonly warningCount?: number;
}

export interface StylelintFileCoverageInput {
  readonly pin: StylelintRunPin;
  /** Caller-supplied complete inventory of changed stylesheets that require lint. */
  readonly files: readonly string[];
  readonly inventoryComplete: boolean;
  readonly observations: readonly StylelintFileObservation[];
}

export type StylelintFileState =
  'clean' | 'warnings' | 'parse_failure' | 'skipped' | 'missing' | 'unknown';

export interface StylelintFileCoverageEntry {
  readonly path: string;
  readonly state: StylelintFileState;
}

export interface StylelintFileCoverageResult {
  readonly validatorVersion: typeof STYLELINT_FILE_COVERAGE_VERSION;
  readonly pin: StylelintRunPin;
  readonly inventory: 'complete' | 'unknown';
  readonly files: readonly StylelintFileCoverageEntry[];
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value) && value.length <= MAX_FILES;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value);
}

function validPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_PATH_LENGTH) return false;
  try {
    return repositoryRelativePath(value, 'invalid_input') === value;
  } catch {
    return false;
  }
}

function samePin(value: Record<string, unknown>, pin: StylelintRunPin): boolean {
  return (
    value.runId === pin.runId &&
    value.tool === pin.tool &&
    value.toolVersion === pin.toolVersion &&
    value.tier === pin.tier
  );
}

/** Joins per-file Stylelint completion observations to a caller-supplied changed stylesheet list. */
export function evaluateStylelintFileCoverage(
  input: StylelintFileCoverageInput,
): StylelintFileCoverageResult {
  if (
    !object(input) ||
    !object(input.pin) ||
    !validId(input.pin.runId) ||
    input.pin.tool !== 'stylelint' ||
    !validId(input.pin.toolVersion) ||
    input.pin.tier !== 0 ||
    typeof input.inventoryComplete !== 'boolean' ||
    !boundedArray(input.files) ||
    !boundedArray(input.observations)
  )
    throw new Error('invalid normalized input');

  const pin: StylelintRunPin = {
    runId: input.pin.runId,
    tool: 'stylelint',
    toolVersion: input.pin.toolVersion,
    tier: 0,
  };
  const expected = new Set<string>();
  for (const path of input.files) {
    if (!validPath(path) || expected.has(path)) throw new Error('invalid normalized input');
    expected.add(path);
  }

  const observations = new Map<string, StylelintFileObservation>();
  let pinsMatch = true;
  for (const raw of input.observations) {
    if (!object(raw) || !validPath(raw.path)) throw new Error('invalid normalized input');
    const path = raw.path;
    if (observations.has(path)) throw new Error('invalid normalized input');
    if (
      !validId(raw.runId) ||
      raw.tool !== 'stylelint' ||
      !validId(raw.toolVersion) ||
      raw.tier !== 0
    )
      throw new Error('invalid normalized input');
    if (!samePin(raw, pin)) pinsMatch = false;
    if (raw.status !== 'completed' && raw.status !== 'parse_failure' && raw.status !== 'skipped')
      throw new Error('invalid normalized input');
    if (
      raw.status === 'completed'
        ? raw.warningCount !== undefined &&
          (!Number.isSafeInteger(raw.warningCount) || (raw.warningCount as number) < 0)
        : raw.warningCount !== undefined
    )
      throw new Error('invalid normalized input');
    observations.set(path, {
      runId: raw.runId,
      tool: raw.tool as 'stylelint',
      toolVersion: raw.toolVersion,
      tier: raw.tier as 0,
      path,
      status: raw.status,
      ...(raw.warningCount === undefined ? {} : { warningCount: raw.warningCount as number }),
    });
  }

  const inventoryKnown = input.inventoryComplete && pinsMatch;
  const files = [...expected]
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((path): StylelintFileCoverageEntry => {
      if (!inventoryKnown) return { path, state: 'unknown' };
      const observation = observations.get(path);
      if (!observation) return { path, state: 'missing' };
      if (observation.status !== 'completed') return { path, state: observation.status };
      return { path, state: (observation.warningCount ?? 0) === 0 ? 'clean' : 'warnings' };
    });

  return {
    validatorVersion: STYLELINT_FILE_COVERAGE_VERSION,
    pin,
    inventory: inventoryKnown ? 'complete' : 'unknown',
    files,
  };
}
