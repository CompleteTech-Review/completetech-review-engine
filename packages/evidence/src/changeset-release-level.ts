import type { ExportNamespace } from './public-export-delta.js';

/** Offline comparison of explicit breaking-export requirements and Changesets levels. */
export const CHANGESET_RELEASE_LEVEL_VERSION = '1.0.0';

export type ReleaseLevel = 'patch' | 'minor' | 'major';
export type ReleaseRemovalCode = 'removed-export' | 'lost-value';

export interface ReleaseRemovalEvidence {
  readonly code: ReleaseRemovalCode;
  readonly packageName: string;
  readonly entryPoint: string;
  readonly name: string;
  readonly namespace: ExportNamespace;
  readonly requiredLevel: ReleaseLevel;
}

export interface ChangesetReleaseDeclaration {
  readonly packageName: string;
  readonly bump: ReleaseLevel;
}

export interface ReleasePackageMapping {
  readonly packageName: string;
  readonly exportPackageName: string;
}

type RemovalIdentity = Pick<
  ReleaseRemovalEvidence,
  'code' | 'packageName' | 'entryPoint' | 'name' | 'namespace' | 'requiredLevel'
>;

export type ChangesetReleaseLevelDiagnostic =
  | {
      readonly code: 'missing-declaration' | 'insufficient-bump';
      readonly packageName: string;
      readonly highestDeclaredLevel?: ReleaseLevel;
      readonly removals: readonly RemovalIdentity[];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unmapped-package' | 'ambiguous-package-mapping';
      readonly packageName: string;
      readonly entryPoint: string;
      readonly name: string;
      readonly namespace: ExportNamespace;
      readonly evidenceLevel: 'static_tool';
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const packagePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const entryPointPattern =
  /^(?:\.|\.\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*)(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)$/;
const exportPattern = /^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/;
const levelRank: Record<ReleaseLevel, number> = { patch: 0, minor: 1, major: 2 };
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const levels = new Set<ReleaseLevel>(['patch', 'minor', 'major']);

function validPackage(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 214 && packagePattern.test(value);
}

/** Compare caller-normalized removals and declarations without reading files or inferring policy. */
export function checkChangesetReleaseLevels(input: {
  readonly releasePackages: readonly ReleasePackageMapping[];
  readonly removals: readonly ReleaseRemovalEvidence[];
  readonly declarations: readonly ChangesetReleaseDeclaration[];
}): {
  readonly validatorVersion: typeof CHANGESET_RELEASE_LEVEL_VERSION;
  readonly diagnostics: readonly ChangesetReleaseLevelDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const { releasePackages, removals, declarations } = input;
  if (
    !Array.isArray(releasePackages) ||
    releasePackages.length > 1000 ||
    !Array.isArray(removals) ||
    removals.length > 1000 ||
    !Array.isArray(declarations) ||
    declarations.length > 1000
  )
    return invalid();

  const releaseNames = new Set<string>();
  const mappings = new Map<string, Set<string>>();
  for (const mapping of releasePackages) {
    if (
      !mapping ||
      typeof mapping !== 'object' ||
      Array.isArray(mapping) ||
      !validPackage(mapping.packageName) ||
      !validPackage(mapping.exportPackageName) ||
      releaseNames.has(mapping.packageName)
    )
      return invalid();
    releaseNames.add(mapping.packageName);
    const targets = mappings.get(mapping.exportPackageName) ?? new Set<string>();
    targets.add(mapping.packageName);
    mappings.set(mapping.exportPackageName, targets);
  }

  const normalizedRemovals: RemovalIdentity[] = [];
  const removalKeys = new Set<string>();
  for (const removal of removals) {
    if (
      !removal ||
      typeof removal !== 'object' ||
      Array.isArray(removal) ||
      (removal.code !== 'removed-export' && removal.code !== 'lost-value') ||
      !validPackage(removal.packageName) ||
      typeof removal.entryPoint !== 'string' ||
      removal.entryPoint.length > 512 ||
      !entryPointPattern.test(removal.entryPoint) ||
      typeof removal.name !== 'string' ||
      !exportPattern.test(removal.name) ||
      (removal.namespace !== 'type' && removal.namespace !== 'value') ||
      !levels.has(removal.requiredLevel)
    )
      return invalid();
    const identity: RemovalIdentity = {
      code: removal.code,
      packageName: removal.packageName,
      entryPoint: removal.entryPoint,
      name: removal.name,
      namespace: removal.namespace,
      requiredLevel: removal.requiredLevel,
    };
    const key = JSON.stringify([
      identity.packageName,
      identity.entryPoint,
      identity.name,
      identity.namespace,
    ]);
    if (removalKeys.has(key)) return invalid();
    removalKeys.add(key);
    normalizedRemovals.push(identity);
  }
  normalizedRemovals.sort(
    (a, b) =>
      compare(a.packageName, b.packageName) ||
      compare(a.entryPoint, b.entryPoint) ||
      compare(a.name, b.name) ||
      compare(a.namespace, b.namespace),
  );

  const bumps = new Map<string, ReleaseLevel[]>();
  for (const declaration of declarations) {
    if (
      !declaration ||
      typeof declaration !== 'object' ||
      Array.isArray(declaration) ||
      !validPackage(declaration.packageName) ||
      !levels.has(declaration.bump)
    )
      return invalid();
    const list = bumps.get(declaration.packageName) ?? [];
    list.push(declaration.bump);
    bumps.set(declaration.packageName, list);
  }

  const grouped = new Map<string, RemovalIdentity[]>();
  const diagnostics: ChangesetReleaseLevelDiagnostic[] = [];
  for (const removal of normalizedRemovals) {
    const targets = mappings.get(removal.packageName);
    if (!targets || targets.size === 0) {
      diagnostics.push({
        code: 'unmapped-package',
        packageName: removal.packageName,
        entryPoint: removal.entryPoint,
        name: removal.name,
        namespace: removal.namespace,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (targets.size !== 1) {
      diagnostics.push({
        code: 'ambiguous-package-mapping',
        packageName: removal.packageName,
        entryPoint: removal.entryPoint,
        name: removal.name,
        namespace: removal.namespace,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const packageName = [...targets][0]!;
    const packageRemovals = grouped.get(packageName) ?? [];
    packageRemovals.push(removal);
    grouped.set(packageName, packageRemovals);
  }

  for (const [packageName, packageRemovals] of grouped) {
    const declared = bumps.get(packageName) ?? [];
    const highest = declared.reduce<ReleaseLevel | undefined>(
      (best, level) => (!best || levelRank[level] > levelRank[best] ? level : best),
      undefined,
    );
    if (!highest) {
      diagnostics.push({
        code: 'missing-declaration',
        packageName,
        removals: packageRemovals,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const unmet = packageRemovals.filter(
      (removal) => levelRank[highest] < levelRank[removal.requiredLevel],
    );
    if (unmet.length > 0)
      diagnostics.push({
        code: 'insufficient-bump',
        packageName,
        highestDeclaredLevel: highest,
        removals: unmet,
        evidenceLevel: 'static_tool',
      });
  }

  diagnostics.sort(
    (a, b) =>
      compare(a.packageName, b.packageName) ||
      compare(a.code, b.code) ||
      compare('entryPoint' in a ? a.entryPoint : '', 'entryPoint' in b ? b.entryPoint : '') ||
      compare('name' in a ? a.name : '', 'name' in b ? b.name : ''),
  );
  return { validatorVersion: CHANGESET_RELEASE_LEVEL_VERSION, diagnostics };
}
