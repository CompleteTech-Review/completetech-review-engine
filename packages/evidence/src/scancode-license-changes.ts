import type { ScanCodeLicenseInventoryResult } from './scancode-license-inventory.js';

export interface ScanCodeLicenseExpressionChange {
  readonly name: string;
  readonly version: string;
  readonly before: string;
  readonly after: string;
}

export interface ScanCodeLicenseCoverageLoss {
  readonly name: string;
  readonly version: string;
  readonly before: string;
}

export interface ScanCodeLicenseChanges {
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly expressionChanges: readonly ScanCodeLicenseExpressionChange[];
  readonly coverageLosses: readonly ScanCodeLicenseCoverageLoss[];
}

function packageKey(name: string, version: string): string {
  return `${name.length}:${name}${version}`;
}

function identityOrder(
  left: { readonly name: string; readonly version: string },
  right: { readonly name: string; readonly version: string },
): number {
  if (left.name !== right.name) return left.name < right.name ? -1 : 1;
  if (left.version !== right.version) return left.version < right.version ? -1 : 1;
  return 0;
}

/** Compares two compatible offline inventories without making policy or legal judgments. */
export function compareScanCodeLicenseInventories(input: {
  readonly before: ScanCodeLicenseInventoryResult;
  readonly after: ScanCodeLicenseInventoryResult;
}): ScanCodeLicenseChanges {
  const { before, after } = input;
  if (
    before.normalizerVersion !== after.normalizerVersion ||
    before.provenance.tool !== after.provenance.tool ||
    before.provenance.version !== after.provenance.version
  ) {
    throw new Error('incompatible snapshots');
  }

  const beforePackages = new Map(
    before.packages.map((pkg) => [packageKey(pkg.name, pkg.version), pkg]),
  );
  const afterPackages = new Map(
    after.packages.map((pkg) => [packageKey(pkg.name, pkg.version), pkg]),
  );
  const expressionChanges: ScanCodeLicenseExpressionChange[] = [];
  const coverageLosses: ScanCodeLicenseCoverageLoss[] = [];
  for (const [key, previous] of beforePackages) {
    if (previous.status !== 'normalized' || previous.normalized === null) continue;
    const current = afterPackages.get(key);
    if (!current) continue;
    const identity = { name: previous.name, version: previous.version };
    if (current.status !== 'normalized' || current.normalized === null) {
      coverageLosses.push({ ...identity, before: previous.normalized });
    } else if (previous.normalized !== current.normalized) {
      expressionChanges.push({
        ...identity,
        before: previous.normalized,
        after: current.normalized,
      });
    }
  }
  expressionChanges.sort(identityOrder);
  coverageLosses.sort(identityOrder);

  return {
    evidenceLevel:
      before.evidenceLevel === 'model_inferred' || after.evidenceLevel === 'model_inferred'
        ? 'model_inferred'
        : 'static_tool',
    expressionChanges,
    coverageLosses,
  };
}
