import {
  normalizeLicenseObservations,
  type LicenseNormalizationInput,
  type LicenseObservation,
  type LicenseTree,
} from './license-expression-normalization.js';

/** Offline reconciliation of caller-decoded ScanCode package rows against a reviewed inventory. */
export const SCANCODE_LICENSE_INVENTORY_VERSION = '1.0.0';

const MAX_PACKAGES = 2_000;
const MAX_SCAN_ROWS = 2_000;
const MAX_CATALOG_ENTRIES = 10_000;
const MAX_TEXT_LENGTH = 1_024;
const MAX_EXPRESSION_LENGTH = 8_192;
const MAX_TOTAL_CHARACTERS = 1_000_000;

export interface ReviewedPackageEntry {
  readonly name: string;
  readonly version: string;
}

export interface ScanCodePackageRow {
  readonly name: string;
  readonly version: string;
  readonly detectedLicenseExpression: string;
}

export type ScanCodeProvenance = LicenseNormalizationInput['provenance'];

export interface ScanCodeLicenseInventoryInput {
  readonly reviewedPackages: readonly ReviewedPackageEntry[];
  readonly scanRows: readonly ScanCodePackageRow[];
  readonly knownLicenses: readonly string[];
  readonly knownExceptions: readonly string[];
  readonly provenance: ScanCodeProvenance;
}

export type ScanCodePackageStatus =
  'normalized' | 'unknown' | 'unsupported' | 'conflict' | 'missing';

export type ScanCodeDiagnostic =
  | { readonly code: 'missing-scan-coverage' }
  | { readonly code: 'conflicting-expressions'; readonly expressions: readonly string[] }
  | { readonly code: 'unsupported-syntax' }
  | { readonly code: 'unknown-license' | 'unknown-exception'; readonly identifier: string };

export interface ScanCodePackageLicenseResult {
  readonly name: string;
  readonly version: string;
  readonly status: ScanCodePackageStatus;
  readonly scanRowCount: number;
  readonly duplicateRowCount: number;
  readonly detectedExpressions: readonly string[];
  readonly normalized: string | null;
  readonly tree: LicenseTree | null;
  readonly diagnostics: readonly ScanCodeDiagnostic[];
}

export interface ScanCodeLicenseInventorySummary {
  readonly reviewedCount: number;
  readonly normalizedCount: number;
  readonly unknownCount: number;
  readonly unsupportedCount: number;
  readonly conflictCount: number;
  readonly missingCount: number;
  readonly scanRowCount: number;
  readonly duplicateRowCount: number;
  readonly unmatchedScanRowCount: number;
}

export interface ScanCodeLicenseInventoryResult {
  readonly validatorVersion: string;
  readonly normalizerVersion: string;
  readonly provenance: {
    readonly origin: 'executed' | 'caller_claimed' | 'model_inferred';
    readonly tool: string;
    readonly version: string;
  };
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly packages: readonly ScanCodePackageLicenseResult[];
  readonly summary: ScanCodeLicenseInventorySummary;
}

function validText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value.trim().length > 0 &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function readLength(value: unknown, max: number): number {
  if (!Array.isArray(value)) throw new Error('invalid input');
  const count = value.length;
  if (!Number.isSafeInteger(count) || count < 0 || count > max) throw new Error('invalid input');
  return count;
}

function snapshotCatalog(values: readonly string[]): string[] {
  const count = readLength(values, MAX_CATALOG_ENTRIES);
  const result: string[] = [];
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(values, i)) throw new Error('invalid inventory');
    const entry = values[i];
    if (typeof entry !== 'string') throw new Error('invalid inventory');
    result.push(entry);
  }
  return result;
}

function packageKey(name: string, version: string): string {
  return `${name.length}:${name}${version}`;
}

export function reconcileScanCodeLicenseInventory(
  input: ScanCodeLicenseInventoryInput,
): ScanCodeLicenseInventoryResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  const provenanceInput = input.provenance;
  if (!provenanceInput || typeof provenanceInput !== 'object' || Array.isArray(provenanceInput)) {
    throw new Error('invalid input');
  }
  const provenance: ScanCodeProvenance = {
    origin: provenanceInput.origin,
    tool: provenanceInput.tool,
    version: provenanceInput.version,
  };

  const reviewedInput = input.reviewedPackages;
  const scanRowsInput = input.scanRows;
  const reviewedCount = readLength(reviewedInput, MAX_PACKAGES);
  const scanRowCount = readLength(scanRowsInput, MAX_SCAN_ROWS);
  const knownLicenses = snapshotCatalog(input.knownLicenses);
  const knownExceptions = snapshotCatalog(input.knownExceptions);

  let characters = 0;
  const reviewedPackages: ReviewedPackageEntry[] = [];
  const matches = new Map<string, { scanRowCount: number; expressions: Set<string> }>();

  for (let i = 0; i < reviewedCount; i++) {
    if (!Object.hasOwn(reviewedInput, i)) throw new Error('invalid reviewed package');
    const entry = reviewedInput[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('invalid reviewed package');
    }
    const name = entry.name;
    const version = entry.version;
    if (!validText(name, MAX_TEXT_LENGTH) || !validText(version, MAX_TEXT_LENGTH)) {
      throw new Error('invalid reviewed package');
    }
    characters += name.length + version.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
    const key = packageKey(name, version);
    if (matches.has(key)) throw new Error('duplicate reviewed package');
    matches.set(key, { scanRowCount: 0, expressions: new Set() });
    reviewedPackages.push({ name, version });
  }

  let unmatchedScanRowCount = 0;
  for (let i = 0; i < scanRowCount; i++) {
    if (!Object.hasOwn(scanRowsInput, i)) throw new Error('invalid scan row');
    const row = scanRowsInput[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error('invalid scan row');
    }
    const name = row.name;
    const version = row.version;
    const expression = row.detectedLicenseExpression;
    if (
      !validText(name, MAX_TEXT_LENGTH) ||
      !validText(version, MAX_TEXT_LENGTH) ||
      typeof expression !== 'string' ||
      expression.length > MAX_EXPRESSION_LENGTH
    ) {
      throw new Error('invalid scan row');
    }
    characters += name.length + version.length + expression.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
    const bucket = matches.get(packageKey(name, version));
    if (!bucket) {
      unmatchedScanRowCount++;
      continue;
    }
    bucket.scanRowCount++;
    bucket.expressions.add(expression);
  }

  const observations: LicenseObservation[] = [];
  const observationIndex = new Map<string, number>();
  for (const pkg of reviewedPackages) {
    const key = packageKey(pkg.name, pkg.version);
    const bucket = matches.get(key)!;
    if (bucket.expressions.size === 1) {
      const [expression] = bucket.expressions;
      observationIndex.set(key, observations.length);
      observations.push({ name: pkg.name, version: pkg.version, expression: expression! });
    }
  }

  const normalized = normalizeLicenseObservations({
    observations,
    knownLicenses,
    knownExceptions,
    provenance,
  });

  let normalizedCount = 0;
  let unknownCount = 0;
  let unsupportedCount = 0;
  let conflictCount = 0;
  let missingCount = 0;
  let duplicateRowCount = 0;

  const packages: ScanCodePackageLicenseResult[] = reviewedPackages.map((pkg) => {
    const key = packageKey(pkg.name, pkg.version);
    const bucket = matches.get(key)!;
    if (bucket.scanRowCount === 0) {
      missingCount++;
      return {
        name: pkg.name,
        version: pkg.version,
        status: 'missing',
        scanRowCount: 0,
        duplicateRowCount: 0,
        detectedExpressions: [],
        normalized: null,
        tree: null,
        diagnostics: [{ code: 'missing-scan-coverage' }],
      };
    }

    const expressions = [...bucket.expressions];
    const duplicates = bucket.scanRowCount - expressions.length;
    duplicateRowCount += duplicates;

    if (expressions.length > 1) {
      conflictCount++;
      return {
        name: pkg.name,
        version: pkg.version,
        status: 'conflict',
        scanRowCount: bucket.scanRowCount,
        duplicateRowCount: duplicates,
        detectedExpressions: expressions,
        normalized: null,
        tree: null,
        diagnostics: [{ code: 'conflicting-expressions', expressions }],
      };
    }

    const entry = normalized.packages[observationIndex.get(key)!]!;
    if (entry.status === 'normalized') normalizedCount++;
    else if (entry.status === 'unknown') unknownCount++;
    else unsupportedCount++;

    return {
      name: pkg.name,
      version: pkg.version,
      status: entry.status,
      scanRowCount: bucket.scanRowCount,
      duplicateRowCount: duplicates,
      detectedExpressions: expressions,
      normalized: entry.normalized,
      tree: entry.tree,
      diagnostics: entry.diagnostics,
    };
  });

  return {
    validatorVersion: SCANCODE_LICENSE_INVENTORY_VERSION,
    normalizerVersion: normalized.validatorVersion,
    provenance: normalized.provenance,
    evidenceLevel: normalized.evidenceLevel,
    packages,
    summary: {
      reviewedCount: reviewedPackages.length,
      normalizedCount,
      unknownCount,
      unsupportedCount,
      conflictCount,
      missingCount,
      scanRowCount,
      duplicateRowCount,
      unmatchedScanRowCount,
    },
  };
}
