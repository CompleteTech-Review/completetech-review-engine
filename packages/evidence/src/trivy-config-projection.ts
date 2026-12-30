import {
  CHANGED_MAX_FILES,
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type LineRange,
} from './changed-lines.js';
import { unsafeCharacters } from './sarif.js';

/** Offline projection of caller-decoded Trivy configuration misconfiguration results. */
export const TRIVY_CONFIG_PROJECTION_VERSION = '1.0.0';

const MAX_FILES = CHANGED_MAX_FILES;
const MAX_OBSERVATIONS = 10_000;
const MAX_ID_LENGTH = 256;
const MAX_VERSION_LENGTH = 128;
const MAX_REVISION_LENGTH = 128;
const MAX_LINE = 10_000_000;

export type TrivyConfigCheckStatus = 'fail' | 'pass' | 'exception' | 'unavailable';
export type TrivyConfigSeverity = 'critical' | 'high' | 'medium' | 'low' | 'unknown';
export type TrivyConfigChangeMatch =
  'changed_line' | 'changed_file' | 'unchanged_file' | 'unmapped';

export interface TrivyConfigExecution {
  readonly toolName: 'trivy-config';
  readonly toolVersion: string;
  readonly reviewedRevision: string;
  readonly tier: 0;
  readonly executionAttributed: boolean;
  readonly reportComplete: boolean;
}

export interface TrivyConfigInventoryFile {
  readonly path: string;
  readonly changedRanges: readonly LineRange[];
}

export interface TrivyConfigLocation {
  readonly path: string;
  readonly startLine?: number;
  readonly endLine?: number;
}

export interface TrivyConfigObservation {
  readonly ruleId: string;
  readonly status: TrivyConfigCheckStatus;
  readonly severity: TrivyConfigSeverity;
  readonly toolVersion: string;
  readonly reviewedRevision: string;
  readonly class?: 'config';
  readonly location?: TrivyConfigLocation;
}

export interface ProjectTrivyConfigInput {
  readonly execution: TrivyConfigExecution;
  readonly inventory: readonly TrivyConfigInventoryFile[];
  readonly inventoryComplete: boolean;
  readonly observations: readonly TrivyConfigObservation[];
}

export interface ProjectedTrivyLocation {
  readonly path: string;
  readonly startLine?: number;
  readonly endLine?: number;
}

export interface ProjectedTrivyCheck {
  readonly ruleId: string;
  readonly status: TrivyConfigCheckStatus;
  readonly severity: TrivyConfigSeverity;
  readonly location: ProjectedTrivyLocation;
  readonly changeMatch: TrivyConfigChangeMatch;
  readonly evidenceLevel?: 'static_tool';
}

export interface ProjectedTrivyConflict {
  readonly ruleId: string;
  readonly location: ProjectedTrivyLocation;
  readonly statuses: readonly TrivyConfigCheckStatus[];
  readonly severities: readonly TrivyConfigSeverity[];
  readonly changeMatch: TrivyConfigChangeMatch;
}

export interface ProjectedTrivyOutOfScope {
  readonly ruleId: string;
  readonly status: TrivyConfigCheckStatus;
  readonly severity: TrivyConfigSeverity;
  readonly location: ProjectedTrivyLocation;
}

export interface ProjectedTrivyMissingLocation {
  readonly ruleId: string;
  readonly status: TrivyConfigCheckStatus;
  readonly severity: TrivyConfigSeverity;
}

export type TrivyConfigDiagnostic =
  | {
      readonly code: 'partial-report' | 'incomplete-inventory' | 'unattributed-execution';
    }
  | {
      readonly code: 'conflicting-results';
      readonly ruleId: string;
      readonly location: ProjectedTrivyLocation;
      readonly statuses: readonly TrivyConfigCheckStatus[];
      readonly severities: readonly TrivyConfigSeverity[];
    }
  | {
      readonly code: 'path-outside-inventory';
      readonly ruleId: string;
      readonly path: string;
    }
  | {
      readonly code: 'missing-location';
      readonly ruleId: string;
    }
  | {
      readonly code: 'missing-line';
      readonly ruleId: string;
      readonly path: string;
    };

export interface TrivyConfigProjection {
  readonly projectionVersion: string;
  readonly tool: {
    readonly name: 'trivy-config';
    readonly version: string;
    readonly tier: 0;
  };
  readonly reviewedRevision: string;
  readonly complete: boolean;
  readonly executionAttributed: boolean;
  readonly failed: readonly ProjectedTrivyCheck[];
  readonly passed: readonly ProjectedTrivyCheck[];
  readonly exceptions: readonly ProjectedTrivyCheck[];
  readonly unavailable: readonly ProjectedTrivyCheck[];
  readonly conflicts: readonly ProjectedTrivyConflict[];
  readonly outOfScope: readonly ProjectedTrivyOutOfScope[];
  readonly missingLocation: readonly ProjectedTrivyMissingLocation[];
  readonly diagnostics: readonly TrivyConfigDiagnostic[];
  readonly summary: {
    readonly failed: number;
    readonly passed: number;
    readonly exceptions: number;
    readonly unavailable: number;
    readonly conflicts: number;
    readonly outOfScope: number;
    readonly missingLocation: number;
  };
}

const STATUSES = new Set<string>(['fail', 'pass', 'exception', 'unavailable']);
const SEVERITIES = new Set<string>(['critical', 'high', 'medium', 'low', 'unknown']);

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function validBoundedToken(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value &&
    !unsafeCharacters(value) &&
    /^[A-Za-z0-9][A-Za-z0-9_.:@/+~-]*$/u.test(value)
  );
}

function validLine(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_LINE
  );
}

function normalizeLocation(location: unknown): ProjectedTrivyLocation {
  if (!location || typeof location !== 'object' || Array.isArray(location)) {
    throw new Error('invalid observation location');
  }
  const candidate = location as TrivyConfigLocation;
  if (typeof candidate.path !== 'string') {
    throw new Error('invalid observation location');
  }
  let path: string;
  try {
    path = repositoryRelativePath(candidate.path, 'invalid_input');
  } catch {
    throw new Error('invalid observation location');
  }
  const { startLine, endLine } = candidate;
  if (startLine === undefined) {
    if (endLine !== undefined) {
      throw new Error('invalid observation location');
    }
    return { path };
  }
  if (!validLine(startLine)) {
    throw new Error('invalid observation location');
  }
  if (endLine === undefined) {
    return { path, startLine, endLine: startLine };
  }
  if (!validLine(endLine) || endLine < startLine) {
    throw new Error('invalid observation location');
  }
  return { path, startLine, endLine };
}

function rangeMatch(
  changed: ReadonlyMap<string, readonly LineRange[]>,
  location: ProjectedTrivyLocation,
): TrivyConfigChangeMatch {
  const ranges = changed.get(location.path);
  if (ranges === undefined) {
    return 'unmapped';
  }
  if (location.startLine === undefined) {
    return 'unmapped';
  }
  if (ranges.length === 0) {
    return 'unchanged_file';
  }
  const endLine = location.endLine ?? location.startLine;
  const overlaps = ranges.some(
    (range) => range.start <= endLine && range.end >= location.startLine!,
  );
  if (overlaps) {
    return 'changed_line';
  }
  const singleLineMatch = matchChange(changed, location.path, location.startLine);
  return singleLineMatch === 'changed_line' ? 'changed_line' : 'changed_file';
}

function compareLocation(left: ProjectedTrivyLocation, right: ProjectedTrivyLocation): number {
  return (
    compareText(left.path, right.path) ||
    (left.startLine ?? 0) - (right.startLine ?? 0) ||
    (left.endLine ?? 0) - (right.endLine ?? 0)
  );
}

function compareCheck(left: ProjectedTrivyCheck, right: ProjectedTrivyCheck): number {
  return (
    compareLocation(left.location, right.location) ||
    compareText(left.ruleId, right.ruleId) ||
    compareText(left.severity, right.severity)
  );
}

function locationKey(ruleId: string, location: ProjectedTrivyLocation): string {
  return JSON.stringify([
    ruleId,
    location.path,
    location.startLine ?? null,
    location.endLine ?? null,
  ]);
}

function checkExecution(execution: unknown): TrivyConfigExecution {
  if (!execution || typeof execution !== 'object' || Array.isArray(execution)) {
    throw new Error('invalid Trivy config execution metadata');
  }
  const value = execution as TrivyConfigExecution;
  if (
    value.toolName !== 'trivy-config' ||
    value.tier !== 0 ||
    !validBoundedToken(value.toolVersion, MAX_VERSION_LENGTH) ||
    !validBoundedToken(value.reviewedRevision, MAX_REVISION_LENGTH) ||
    typeof value.executionAttributed !== 'boolean' ||
    typeof value.reportComplete !== 'boolean'
  ) {
    throw new Error('invalid Trivy config execution metadata');
  }
  return value;
}

/**
 * Projects caller-decoded Trivy configuration scan observations onto a reviewed
 * repository manifest inventory and changed line ranges. Raw snippets, messages
 * and other free-form report fields are discarded.
 */
export function projectTrivyConfig(input: ProjectTrivyConfigInput): TrivyConfigProjection {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    typeof input.inventoryComplete !== 'boolean' ||
    !Array.isArray(input.inventory) ||
    !Array.isArray(input.observations) ||
    input.inventory.length > MAX_FILES ||
    input.observations.length > MAX_OBSERVATIONS
  ) {
    throw new Error('invalid Trivy config projection input');
  }

  const execution = checkExecution(input.execution);

  const inventoryEntries: { path: string; lines: readonly LineRange[] }[] = [];
  for (let index = 0; index < input.inventory.length; index++) {
    if (!Object.hasOwn(input.inventory, index)) {
      throw new Error('invalid Trivy config inventory');
    }
    const file = input.inventory[index];
    if (
      !file ||
      typeof file !== 'object' ||
      typeof file.path !== 'string' ||
      !Array.isArray(file.changedRanges)
    ) {
      throw new Error('invalid Trivy config inventory');
    }
    let canonical: string;
    try {
      canonical = repositoryRelativePath(file.path, 'invalid_input');
    } catch {
      throw new Error('invalid Trivy config inventory');
    }
    if (canonical !== file.path) {
      throw new Error('invalid Trivy config inventory');
    }
    inventoryEntries.push({ path: file.path, lines: file.changedRanges });
  }

  let changed: ReadonlyMap<string, readonly LineRange[]>;
  try {
    changed = indexChangedLines(inventoryEntries);
  } catch {
    throw new Error('invalid Trivy config inventory');
  }

  const complete = execution.reportComplete && input.inventoryComplete;
  const diagnostics: TrivyConfigDiagnostic[] = [];
  if (!execution.reportComplete) {
    diagnostics.push({ code: 'partial-report' });
  }
  if (!input.inventoryComplete) {
    diagnostics.push({ code: 'incomplete-inventory' });
  }
  if (!execution.executionAttributed) {
    diagnostics.push({ code: 'unattributed-execution' });
  }

  const inScopeGroups = new Map<
    string,
    {
      ruleId: string;
      location: ProjectedTrivyLocation;
      variants: Map<string, { status: TrivyConfigCheckStatus; severity: TrivyConfigSeverity }>;
    }
  >();
  const outOfScopeMap = new Map<string, ProjectedTrivyOutOfScope>();
  const missingLocationMap = new Map<string, ProjectedTrivyMissingLocation>();

  for (let index = 0; index < input.observations.length; index++) {
    if (!Object.hasOwn(input.observations, index)) {
      throw new Error('invalid Trivy config observation');
    }
    const observation = input.observations[index];
    if (!observation || typeof observation !== 'object' || Array.isArray(observation)) {
      throw new Error('invalid Trivy config observation');
    }
    if (observation.class !== undefined && observation.class !== 'config') {
      throw new Error('unsupported observation class');
    }
    if (observation.toolVersion !== execution.toolVersion) {
      throw new Error('tool version mismatch');
    }
    if (observation.reviewedRevision !== execution.reviewedRevision) {
      throw new Error('reviewed revision mismatch');
    }
    if (
      !validBoundedToken(observation.ruleId, MAX_ID_LENGTH) ||
      !STATUSES.has(observation.status) ||
      !SEVERITIES.has(observation.severity)
    ) {
      throw new Error('invalid Trivy config observation');
    }

    if (observation.location === undefined) {
      const key = JSON.stringify([observation.ruleId, observation.status, observation.severity]);
      if (!missingLocationMap.has(key)) {
        missingLocationMap.set(key, {
          ruleId: observation.ruleId,
          status: observation.status,
          severity: observation.severity,
        });
      }
      continue;
    }

    const location = normalizeLocation(observation.location);
    if (!changed.has(location.path)) {
      const key = JSON.stringify([
        observation.ruleId,
        observation.status,
        observation.severity,
        location.path,
        location.startLine ?? null,
        location.endLine ?? null,
      ]);
      if (!outOfScopeMap.has(key)) {
        outOfScopeMap.set(key, {
          ruleId: observation.ruleId,
          status: observation.status,
          severity: observation.severity,
          location,
        });
      }
      continue;
    }

    const key = locationKey(observation.ruleId, location);
    let group = inScopeGroups.get(key);
    if (!group) {
      group = {
        ruleId: observation.ruleId,
        location,
        variants: new Map(),
      };
      inScopeGroups.set(key, group);
    }
    const variantKey = JSON.stringify([observation.status, observation.severity]);
    group.variants.set(variantKey, {
      status: observation.status,
      severity: observation.severity,
    });
  }

  const failed: ProjectedTrivyCheck[] = [];
  const passed: ProjectedTrivyCheck[] = [];
  const exceptions: ProjectedTrivyCheck[] = [];
  const unavailable: ProjectedTrivyCheck[] = [];
  const conflicts: ProjectedTrivyConflict[] = [];

  for (const [, group] of [...inScopeGroups].sort(([a], [b]) => compareText(a, b))) {
    const changeMatch = rangeMatch(changed, group.location);
    if (group.location.startLine === undefined) {
      diagnostics.push({
        code: 'missing-line',
        ruleId: group.ruleId,
        path: group.location.path,
      });
    }

    if (group.variants.size > 1) {
      const statuses = [...new Set([...group.variants.values()].map((item) => item.status))].sort(
        compareText,
      );
      const severities = [
        ...new Set([...group.variants.values()].map((item) => item.severity)),
      ].sort(compareText);
      conflicts.push({
        ruleId: group.ruleId,
        location: group.location,
        statuses,
        severities,
        changeMatch,
      });
      diagnostics.push({
        code: 'conflicting-results',
        ruleId: group.ruleId,
        location: group.location,
        statuses,
        severities,
      });
      continue;
    }

    const single = group.variants.values().next().value!;
    const qualifiesStaticTool =
      execution.executionAttributed &&
      complete &&
      group.location.startLine !== undefined &&
      (single.status === 'fail' || single.status === 'pass');

    const check: ProjectedTrivyCheck = {
      ruleId: group.ruleId,
      status: single.status,
      severity: single.severity,
      location: group.location,
      changeMatch,
      ...(qualifiesStaticTool ? { evidenceLevel: 'static_tool' as const } : {}),
    };

    if (single.status === 'fail') failed.push(check);
    else if (single.status === 'pass') passed.push(check);
    else if (single.status === 'exception') exceptions.push(check);
    else unavailable.push(check);
  }

  const outOfScope = [...outOfScopeMap.values()].sort(
    (left, right) =>
      compareLocation(left.location, right.location) ||
      compareText(left.ruleId, right.ruleId) ||
      compareText(left.status, right.status) ||
      compareText(left.severity, right.severity),
  );
  for (const item of outOfScope) {
    diagnostics.push({
      code: 'path-outside-inventory',
      ruleId: item.ruleId,
      path: item.location.path,
    });
  }

  const missingLocation = [...missingLocationMap.values()].sort(
    (left, right) =>
      compareText(left.ruleId, right.ruleId) ||
      compareText(left.status, right.status) ||
      compareText(left.severity, right.severity),
  );
  for (const item of missingLocation) {
    diagnostics.push({
      code: 'missing-location',
      ruleId: item.ruleId,
    });
  }

  failed.sort(compareCheck);
  passed.sort(compareCheck);
  exceptions.sort(compareCheck);
  unavailable.sort(compareCheck);
  conflicts.sort(
    (left, right) =>
      compareLocation(left.location, right.location) || compareText(left.ruleId, right.ruleId),
  );

  return {
    projectionVersion: TRIVY_CONFIG_PROJECTION_VERSION,
    tool: {
      name: 'trivy-config',
      version: execution.toolVersion,
      tier: 0,
    },
    reviewedRevision: execution.reviewedRevision,
    complete,
    executionAttributed: execution.executionAttributed,
    failed,
    passed,
    exceptions,
    unavailable,
    conflicts,
    outOfScope,
    missingLocation,
    diagnostics,
    summary: {
      failed: failed.length,
      passed: passed.length,
      exceptions: exceptions.length,
      unavailable: unavailable.length,
      conflicts: conflicts.length,
      outOfScope: outOfScope.length,
      missingLocation: missingLocation.length,
    },
  };
}
