/** Offline PolicyAudit file-coverage join for caller-normalized REUSE observations. */

export const REUSE_FILE_COVERAGE_VERSION = '1.0.0' as const;

const MAX_INVENTORY_FILES = 10_000;
const MAX_OBSERVATIONS = 10_000;
const MAX_PATH_LENGTH = 1_024;
const MAX_PROVENANCE_LENGTH = 256;
const MAX_TOTAL_PATH_UNITS = 1_000_000;
const MAX_DIAGNOSTICS = 200;

export type ReuseProvenanceOrigin = 'executed' | 'caller_claimed' | 'model_inferred';

export interface ReuseToolProvenance {
  readonly origin: ReuseProvenanceOrigin;
  readonly tool: string;
  readonly version: string;
}

export interface ReuseFileObservation {
  readonly path: string;
  readonly hasLicense: boolean;
  readonly hasCopyright: boolean;
}

export interface ReuseFileCoverageInput {
  readonly inventory: readonly string[];
  readonly observations: readonly ReuseFileObservation[];
  readonly complete: boolean;
  readonly provenance: ReuseToolProvenance;
}

export type ReuseMetadataCategory = 'license' | 'copyright';

export type ReuseFileStatus =
  | 'covered'
  | 'missing_license'
  | 'missing_copyright'
  | 'missing_license_and_copyright'
  | 'unobserved_incomplete';

export type ReuseDiagnosticCode =
  | 'missing-license'
  | 'missing-copyright'
  | 'unobserved-incomplete'
  | 'observation-outside-inventory';

export interface ReuseCoverageDiagnostic {
  readonly code: ReuseDiagnosticCode;
  readonly path: string;
}

export interface ReuseFileCoverageEntry {
  readonly path: string;
  readonly observed: boolean;
  readonly status: ReuseFileStatus;
  readonly missing: readonly ReuseMetadataCategory[];
}

export interface ReuseFileCoverageSummary {
  readonly inventoryFiles: number;
  readonly observedFiles: number;
  readonly coveredFiles: number;
  readonly missingLicenseFiles: number;
  readonly missingCopyrightFiles: number;
  readonly missingBothFiles: number;
  readonly unobservedIncompleteFiles: number;
  readonly outsideInventoryObservations: number;
}

export interface ReuseFileCoverageResult {
  readonly validatorVersion: typeof REUSE_FILE_COVERAGE_VERSION;
  readonly provenance: ReuseToolProvenance;
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly complete: boolean;
  readonly summary: ReuseFileCoverageSummary;
  readonly files: readonly ReuseFileCoverageEntry[];
  readonly diagnostics: readonly ReuseCoverageDiagnostic[];
  readonly totalDiagnostics: number;
  readonly diagnosticsTruncated: boolean;
}

export type ReuseCoverageErrorCode =
  | 'invalid-input'
  | 'invalid-provenance'
  | 'invalid-path'
  | 'duplicate-path'
  | 'invalid-observation'
  | 'resource-limit';

export class ReuseCoverageError extends Error {
  readonly code: ReuseCoverageErrorCode;

  constructor(code: ReuseCoverageErrorCode, message: string) {
    super(message);
    this.name = 'ReuseCoverageError';
    this.code = code;
  }
}

const VALID_ORIGINS = new Set<string>(['executed', 'caller_claimed', 'model_inferred']);
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) {
      return true;
    }
  }
  return false;
}

function isNonEmptyText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim().length > 0 &&
    !hasControlChar(value)
  );
}

function isExactNormalizedPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_PATH_LENGTH) return false;
  if (value !== value.trim()) return false;
  if (hasControlChar(value)) return false;
  if (value.includes('\\')) return false;
  if (value.startsWith('/') || value.endsWith('/')) return false;
  if (WINDOWS_DRIVE_PREFIX.test(value)) return false;

  const segments = value.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return false;
    }
  }
  return true;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function readProvenance(value: unknown): ReuseToolProvenance {
  if (typeof value !== 'object' || value === null) {
    throw new ReuseCoverageError('invalid-provenance', 'Invalid tool provenance');
  }
  const raw = value as Record<string, unknown>;
  const origin = raw.origin;
  const tool = raw.tool;
  const version = raw.version;
  if (
    typeof origin !== 'string' ||
    !VALID_ORIGINS.has(origin) ||
    !isNonEmptyText(tool, MAX_PROVENANCE_LENGTH) ||
    !isNonEmptyText(version, MAX_PROVENANCE_LENGTH)
  ) {
    throw new ReuseCoverageError('invalid-provenance', 'Invalid tool provenance');
  }
  return {
    origin: origin as ReuseProvenanceOrigin,
    tool,
    version,
  };
}

function captureArrayLength(
  value: unknown,
  maxLength: number,
  errorCode: ReuseCoverageErrorCode,
  label: string,
): number {
  if (!Array.isArray(value)) {
    throw new ReuseCoverageError(errorCode, `Invalid ${label}`);
  }
  const count = (value as { length: unknown }).length;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new ReuseCoverageError(errorCode, `Invalid ${label}`);
  }
  if (count > maxLength) {
    throw new ReuseCoverageError('resource-limit', `${label} exceeds limit`);
  }
  return count;
}

interface CapturedObservation {
  readonly hasLicense: boolean;
  readonly hasCopyright: boolean;
}

/**
 * Joins caller-normalized REUSE license/copyright presence flags to an
 * explicit inventory of exact normalized repository-relative POSIX paths.
 *
 * This pure offline function does not execute tools, resolve exclusions,
 * copy author names or license text, or emit compliance or release verdicts.
 */
export function evaluateReuseFileCoverage(input: ReuseFileCoverageInput): ReuseFileCoverageResult {
  if (typeof input !== 'object' || input === null) {
    throw new ReuseCoverageError('invalid-input', 'Invalid input');
  }

  const provenance = readProvenance(input.provenance);
  const complete = input.complete;
  if (typeof complete !== 'boolean') {
    throw new ReuseCoverageError('invalid-input', 'Invalid completeness flag');
  }

  const rawInventory = input.inventory;
  const rawObservations = input.observations;
  const inventoryLength = captureArrayLength(
    rawInventory,
    MAX_INVENTORY_FILES,
    'invalid-input',
    'inventory',
  );
  const observationLength = captureArrayLength(
    rawObservations,
    MAX_OBSERVATIONS,
    'invalid-observation',
    'observations',
  );

  let totalPathUnits = 0;

  const inventoryPaths = new Set<string>();
  for (let i = 0; i < inventoryLength; i++) {
    if (!Object.hasOwn(rawInventory, i)) {
      throw new ReuseCoverageError('invalid-input', 'Invalid inventory entry');
    }
    const path = rawInventory[i];
    if (!isExactNormalizedPath(path)) {
      throw new ReuseCoverageError('invalid-path', 'Invalid normalized path');
    }
    totalPathUnits += path.length;
    if (totalPathUnits > MAX_TOTAL_PATH_UNITS) {
      throw new ReuseCoverageError('resource-limit', 'Total path units exceed limit');
    }
    if (inventoryPaths.has(path)) {
      throw new ReuseCoverageError('duplicate-path', 'Duplicate inventory path');
    }
    inventoryPaths.add(path);
  }

  const observationsByPath = new Map<string, CapturedObservation>();
  for (let i = 0; i < observationLength; i++) {
    if (!Object.hasOwn(rawObservations, i)) {
      throw new ReuseCoverageError('invalid-observation', 'Invalid observation entry');
    }
    const entry = rawObservations[i];
    if (typeof entry !== 'object' || entry === null) {
      throw new ReuseCoverageError('invalid-observation', 'Invalid observation entry');
    }
    const path = entry.path;
    const hasLicense = entry.hasLicense;
    const hasCopyright = entry.hasCopyright;
    if (!isExactNormalizedPath(path)) {
      throw new ReuseCoverageError('invalid-path', 'Invalid normalized path');
    }
    if (typeof hasLicense !== 'boolean' || typeof hasCopyright !== 'boolean') {
      throw new ReuseCoverageError('invalid-observation', 'Invalid observation flags');
    }
    totalPathUnits += path.length;
    if (totalPathUnits > MAX_TOTAL_PATH_UNITS) {
      throw new ReuseCoverageError('resource-limit', 'Total path units exceed limit');
    }
    if (observationsByPath.has(path)) {
      throw new ReuseCoverageError('duplicate-path', 'Duplicate observation path');
    }
    observationsByPath.set(path, { hasLicense, hasCopyright });
  }

  const sortedInventory = [...inventoryPaths].sort(compareText);
  const files: ReuseFileCoverageEntry[] = [];
  const diagnostics: ReuseCoverageDiagnostic[] = [];

  let observedFiles = 0;
  let coveredFiles = 0;
  let missingLicenseFiles = 0;
  let missingCopyrightFiles = 0;
  let missingBothFiles = 0;
  let unobservedIncompleteFiles = 0;

  for (const path of sortedInventory) {
    const observation = observationsByPath.get(path);
    if (!observation) {
      if (complete) {
        missingBothFiles++;
        files.push({
          path,
          observed: false,
          status: 'missing_license_and_copyright',
          missing: ['license', 'copyright'],
        });
        diagnostics.push({ code: 'missing-copyright', path }, { code: 'missing-license', path });
      } else {
        unobservedIncompleteFiles++;
        files.push({
          path,
          observed: false,
          status: 'unobserved_incomplete',
          missing: [],
        });
        diagnostics.push({ code: 'unobserved-incomplete', path });
      }
      continue;
    }

    observedFiles++;
    const { hasLicense, hasCopyright } = observation;
    if (hasLicense && hasCopyright) {
      coveredFiles++;
      files.push({ path, observed: true, status: 'covered', missing: [] });
    } else if (!hasLicense && hasCopyright) {
      missingLicenseFiles++;
      files.push({ path, observed: true, status: 'missing_license', missing: ['license'] });
      diagnostics.push({ code: 'missing-license', path });
    } else if (hasLicense && !hasCopyright) {
      missingCopyrightFiles++;
      files.push({ path, observed: true, status: 'missing_copyright', missing: ['copyright'] });
      diagnostics.push({ code: 'missing-copyright', path });
    } else {
      missingBothFiles++;
      files.push({
        path,
        observed: true,
        status: 'missing_license_and_copyright',
        missing: ['license', 'copyright'],
      });
      diagnostics.push({ code: 'missing-copyright', path }, { code: 'missing-license', path });
    }
  }

  let outsideInventoryObservations = 0;
  for (const path of observationsByPath.keys()) {
    if (!inventoryPaths.has(path)) {
      outsideInventoryObservations++;
      diagnostics.push({ code: 'observation-outside-inventory', path });
    }
  }

  diagnostics.sort(
    (left, right) => compareText(left.path, right.path) || compareText(left.code, right.code),
  );
  const totalDiagnostics = diagnostics.length;
  const boundedDiagnostics =
    totalDiagnostics > MAX_DIAGNOSTICS ? diagnostics.slice(0, MAX_DIAGNOSTICS) : diagnostics;

  return {
    validatorVersion: REUSE_FILE_COVERAGE_VERSION,
    provenance,
    evidenceLevel: provenance.origin === 'executed' ? 'static_tool' : 'model_inferred',
    complete,
    summary: {
      inventoryFiles: sortedInventory.length,
      observedFiles,
      coveredFiles,
      missingLicenseFiles,
      missingCopyrightFiles,
      missingBothFiles,
      unobservedIncompleteFiles,
      outsideInventoryObservations,
    },
    files,
    diagnostics: boundedDiagnostics,
    totalDiagnostics,
    diagnosticsTruncated: totalDiagnostics > MAX_DIAGNOSTICS,
  };
}
