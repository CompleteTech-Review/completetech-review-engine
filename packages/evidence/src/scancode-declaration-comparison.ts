import { normalizeLicenseObservations } from './license-expression-normalization.js';
import {
  reconcileScanCodeLicenseInventory,
  type ScanCodeLicenseInventoryInput,
} from './scancode-license-inventory.js';

export interface DeclaredPackageLicense {
  readonly name: string;
  readonly version: string;
  readonly expression: string;
}

export interface ScanCodeDeclarationComparisonInput extends Omit<
  ScanCodeLicenseInventoryInput,
  'reviewedPackages'
> {
  readonly declarations: readonly DeclaredPackageLicense[];
  readonly reviewedPackages: ScanCodeLicenseInventoryInput['reviewedPackages'];
}

export type ScanCodeDeclarationStatus =
  | 'match'
  | 'different'
  | 'missing-declaration'
  | 'declaration-conflict'
  | 'declaration-unknown'
  | 'declaration-unsupported'
  | 'scan-missing'
  | 'scan-conflict'
  | 'scan-unknown'
  | 'scan-unsupported';

export interface ScanCodeDeclarationResult {
  readonly name: string;
  readonly version: string;
  readonly status: ScanCodeDeclarationStatus;
  readonly declaredExpressions: readonly string[];
  readonly declaredNormalized: string | null;
  readonly detectedExpressions: readonly string[];
  readonly detectedNormalized: string | null;
}

function key(name: string, version: string): string {
  return `${name.length}:${name}${version}`;
}

/** Compares declarations with one reconciled ScanCode snapshot using the supplied catalogs. */
export function compareScanCodeDeclarations(input: ScanCodeDeclarationComparisonInput) {
  const inventory = reconcileScanCodeLicenseInventory(input);
  const byPackage = new Map<string, Set<string>>();
  for (const declaration of input.declarations) {
    const id = key(declaration.name, declaration.version);
    const expressions = byPackage.get(id) ?? new Set<string>();
    expressions.add(declaration.expression);
    byPackage.set(id, expressions);
  }
  const unique = [...byPackage].flatMap(([id, expressions]) => {
    if (expressions.size !== 1) return [];
    const pkg = inventory.packages.find(
      (candidate) => key(candidate.name, candidate.version) === id,
    );
    if (!pkg) return [];
    return [{ name: pkg.name, version: pkg.version, expression: [...expressions][0]! }];
  });
  const normalized = normalizeLicenseObservations({
    observations: unique,
    knownLicenses: input.knownLicenses,
    knownExceptions: input.knownExceptions,
    provenance: input.provenance,
  });
  const declared = new Map(normalized.packages.map((pkg) => [key(pkg.name, pkg.version), pkg]));
  const packages: ScanCodeDeclarationResult[] = inventory.packages.map((scan) => {
    const id = key(scan.name, scan.version);
    const declarations = [...(byPackage.get(id) ?? [])];
    const declaration = declared.get(id);
    let status: ScanCodeDeclarationStatus;
    if (declarations.length === 0) status = 'missing-declaration';
    else if (declarations.length > 1) status = 'declaration-conflict';
    else if (declaration?.status === 'unknown') status = 'declaration-unknown';
    else if (declaration?.status === 'unsupported') status = 'declaration-unsupported';
    else if (scan.status === 'missing') status = 'scan-missing';
    else if (scan.status === 'conflict') status = 'scan-conflict';
    else if (scan.status === 'unknown') status = 'scan-unknown';
    else if (scan.status === 'unsupported') status = 'scan-unsupported';
    else
      status =
        JSON.stringify(declaration?.tree) === JSON.stringify(scan.tree) ? 'match' : 'different';
    return {
      name: scan.name,
      version: scan.version,
      status,
      declaredExpressions: declarations,
      declaredNormalized: declaration?.normalized ?? null,
      detectedExpressions: scan.detectedExpressions,
      detectedNormalized: scan.normalized,
    };
  });
  return {
    provenance: inventory.provenance,
    evidenceLevel: inventory.evidenceLevel,
    normalizerVersion: inventory.normalizerVersion,
    packages,
  };
}
