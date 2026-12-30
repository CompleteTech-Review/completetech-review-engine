import type { LicenseTree } from './license-expression-normalization.js';
import type { ScanCodeLicenseInventoryResult } from './scancode-license-inventory.js';

/** Offline comparison of normalized ScanCode exceptions with caller-reviewed texts. */
export const LICENSE_EXCEPTION_COVERAGE_VERSION = '1.0.0';

export interface ReviewedLicenseExceptionText {
  readonly identifier: string;
  readonly text: string;
}

export interface LicenseExceptionCoverageInput {
  readonly scan: ScanCodeLicenseInventoryResult;
  readonly reviewedExceptionTexts: readonly ReviewedLicenseExceptionText[];
  readonly inventoryCompleteness: 'complete' | 'incomplete';
}

export type LicenseExceptionTextStatus = 'present' | 'missing' | 'inventory-incomplete' | 'unknown';

export interface LicenseExceptionReferenceCoverage {
  readonly identifier: string;
  readonly textStatus: LicenseExceptionTextStatus;
}

export interface LicenseExceptionPackageCoverage {
  readonly name: string;
  readonly version: string;
  readonly scanStatus: ScanCodeLicenseInventoryResult['packages'][number]['status'];
  readonly exceptions: readonly LicenseExceptionReferenceCoverage[];
}

export interface LicenseExceptionCoverageResult {
  readonly validatorVersion: typeof LICENSE_EXCEPTION_COVERAGE_VERSION;
  readonly provenance: ScanCodeLicenseInventoryResult['provenance'];
  readonly evidenceLevel: ScanCodeLicenseInventoryResult['evidenceLevel'];
  readonly inventoryCompleteness: LicenseExceptionCoverageInput['inventoryCompleteness'];
  readonly packages: readonly LicenseExceptionPackageCoverage[];
}

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1_000_000 &&
    value.trim().length > 0 &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127;
    })
  );
}

function collectExceptions(tree: LicenseTree, result: Set<string>): void {
  if (tree.type === 'license') return;
  if (tree.type === 'with') {
    result.add(tree.exception);
    collectExceptions(tree.license, result);
    return;
  }
  collectExceptions(tree.left, result);
  collectExceptions(tree.right, result);
}

export function assessLicenseExceptionCoverage(
  input: LicenseExceptionCoverageInput,
): LicenseExceptionCoverageResult {
  if (
    !isRecord(input) ||
    !isRecord(input.scan) ||
    !Array.isArray(input.reviewedExceptionTexts) ||
    (input.inventoryCompleteness !== 'complete' && input.inventoryCompleteness !== 'incomplete')
  ) {
    throw new Error('invalid input');
  }

  const inventory = new Map<string, string>();
  const entries = input.reviewedExceptionTexts;
  const count = entries.length;
  if (!Number.isSafeInteger(count) || count > 10_000) throw new Error('invalid input');
  let totalTextLength = 0;
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(entries, i)) throw new Error('invalid reviewed exception text');
    const entry = entries[i];
    if (
      !isRecord(entry) ||
      typeof entry.identifier !== 'string' ||
      entry.identifier.length > 128 ||
      !identifierPattern.test(entry.identifier) ||
      !validText(entry.text) ||
      inventory.has(entry.identifier)
    ) {
      throw new Error('invalid reviewed exception text');
    }
    totalTextLength += entry.identifier.length + entry.text.length;
    if (totalTextLength > 10_000_000) throw new Error('resource limit');
    inventory.set(entry.identifier, entry.text);
  }

  const scanResult = input.scan as ScanCodeLicenseInventoryResult;
  if (!Array.isArray(scanResult.packages) || scanResult.packages.length > 2_000) {
    throw new Error('invalid scan');
  }
  const scanPackages: ScanCodeLicenseInventoryResult['packages'] = scanResult.packages;
  const packages = scanPackages.map((pkg) => {
    const exceptions = new Set<string>();
    if (pkg.tree !== null) collectExceptions(pkg.tree, exceptions);
    const unknownExceptions = new Set<string>();
    for (const diagnostic of pkg.diagnostics) {
      if (diagnostic.code === 'unknown-exception') unknownExceptions.add(diagnostic.identifier);
    }
    return {
      name: pkg.name,
      version: pkg.version,
      scanStatus: pkg.status,
      exceptions: [...exceptions].map((identifier) => ({
        identifier,
        textStatus: unknownExceptions.has(identifier)
          ? ('unknown' as const)
          : inventory.has(identifier)
            ? ('present' as const)
            : input.inventoryCompleteness === 'complete'
              ? ('missing' as const)
              : ('inventory-incomplete' as const),
      })),
    };
  });

  return {
    validatorVersion: LICENSE_EXCEPTION_COVERAGE_VERSION,
    provenance: scanResult.provenance,
    evidenceLevel: scanResult.evidenceLevel,
    inventoryCompleteness: input.inventoryCompleteness,
    packages,
  };
}
