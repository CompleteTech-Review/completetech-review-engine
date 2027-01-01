/** Compares declared Cargo feature keys from bounded decoded metadata; never invokes Cargo or reads the filesystem. */
export const CARGO_OPTIONAL_FEATURE_REMOVAL_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const FEATURE_LIMIT = 256;
const FEATURE_NAME_LIMIT = 128;
const PACKAGE_ID_LIMIT = 1024;
const CANONICAL_ID_LIMIT = 256;
const CORRESPONDENCE_LIMIT = 2000;
const EXPANSION_LIMIT = 256;
const EXPANSION_ITEM_LIMIT = 256;

export interface CargoOptionalFeaturePackage {
  readonly id: string;
  /** Omitted feature maps indicate partial metadata; an empty map is complete and meaningful. */
  readonly features?: Readonly<Record<string, readonly string[]>>;
}

export interface CargoOptionalFeatureMetadata {
  readonly packages: readonly CargoOptionalFeaturePackage[];
  readonly workspace_members: readonly string[];
}

export interface CargoOptionalFeatureObservation {
  readonly source: 'tool' | 'synthetic' | 'model' | 'unknown';
  readonly trusted: boolean;
  readonly metadata: CargoOptionalFeatureMetadata;
}

export interface CargoOptionalFeatureCorrespondence {
  readonly canonicalId: string;
  readonly basePackageId?: string;
  readonly headPackageId?: string;
}

export interface CargoOptionalFeatureRemovalInput {
  readonly base: CargoOptionalFeatureObservation;
  readonly head: CargoOptionalFeatureObservation;
  readonly correspondence: readonly CargoOptionalFeatureCorrespondence[];
}

export interface CargoOptionalFeatureRemoval {
  readonly package: string;
  readonly feature: string;
  readonly basePackageId: string;
  readonly headPackageId: string;
}

export type CargoOptionalFeatureRemovalDiagnosticCode =
  | 'non_tool_observation'
  | 'untrusted_observation'
  | 'missing_metadata'
  | 'ambiguous_correspondence'
  | 'unmapped_package';

export interface CargoOptionalFeatureRemovalDiagnostic {
  readonly code: CargoOptionalFeatureRemovalDiagnosticCode;
  readonly side?: 'base' | 'head';
  readonly canonicalId?: string;
  readonly packageId?: string;
}

export interface CargoOptionalFeatureRemovalResult {
  readonly adapterVersion: typeof CARGO_OPTIONAL_FEATURE_REMOVAL_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly diagnostics: readonly CargoOptionalFeatureRemovalDiagnostic[];
  readonly removals: readonly CargoOptionalFeatureRemoval[];
}

const invalid = (): never => {
  throw new Error('invalid cargo optional feature removal input');
};
const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const validString = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= limit;
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!Object.hasOwn(value, i)) return false;
  return true;
}

function readObservation(
  side: 'base' | 'head',
  raw: unknown,
  diagnostics: CargoOptionalFeatureRemovalDiagnostic[],
): { readonly members: Set<string>; readonly features: Map<string, Set<string>> } {
  if (!isRecord(raw)) return invalid();
  const source = raw['source'];
  if (
    !['tool', 'synthetic', 'model', 'unknown'].includes(source as string) ||
    typeof raw['trusted'] !== 'boolean'
  )
    return invalid();
  if (source !== 'tool') diagnostics.push({ code: 'non_tool_observation', side });
  if (!raw['trusted']) diagnostics.push({ code: 'untrusted_observation', side });
  const metadata = raw['metadata'];
  if (!isRecord(metadata)) return invalid();
  const packages = metadata['packages'];
  const workspaceMembers = metadata['workspace_members'];
  if (
    !isDenseArray(packages) ||
    packages.length > PACKAGE_LIMIT ||
    !isDenseArray(workspaceMembers) ||
    workspaceMembers.length > PACKAGE_LIMIT
  )
    return invalid();
  const packageFeatures = new Map<string, Set<string> | null>();
  for (const entry of packages) {
    if (!isRecord(entry)) return invalid();
    const id = entry['id'];
    if (!validString(id, PACKAGE_ID_LIMIT) || packageFeatures.has(id)) return invalid();
    const rawFeatures = entry['features'];
    if (rawFeatures === undefined) {
      packageFeatures.set(id, null);
      continue;
    }
    if (!isRecord(rawFeatures)) return invalid();
    const keys = Object.keys(rawFeatures);
    if (keys.length > FEATURE_LIMIT) return invalid();
    const featureSet = new Set<string>();
    for (const key of keys) {
      if (!validString(key, FEATURE_NAME_LIMIT)) return invalid();
      const expansion = rawFeatures[key];
      if (!isDenseArray(expansion) || expansion.length > EXPANSION_LIMIT) return invalid();
      for (const item of expansion) if (!validString(item, EXPANSION_ITEM_LIMIT)) return invalid();
      featureSet.add(key);
    }
    packageFeatures.set(id, featureSet);
  }
  const members = new Set<string>();
  for (const id of workspaceMembers) {
    if (!validString(id, PACKAGE_ID_LIMIT) || members.has(id)) return invalid();
    members.add(id);
  }
  return {
    members,
    features: new Map(
      [...packageFeatures].filter((entry): entry is [string, Set<string>] => entry[1] !== null),
    ),
  };
}

export function compareCargoOptionalFeatureRemovals(
  input: CargoOptionalFeatureRemovalInput,
): CargoOptionalFeatureRemovalResult {
  if (!isRecord(input)) return invalid();
  const diagnostics: CargoOptionalFeatureRemovalDiagnostic[] = [];
  const base = readObservation('base', input['base'], diagnostics);
  const head = readObservation('head', input['head'], diagnostics);
  const rawCorrespondence = input['correspondence'];
  if (!isDenseArray(rawCorrespondence) || rawCorrespondence.length > CORRESPONDENCE_LIMIT)
    return invalid();
  const baseMap = new Map<string, string>();
  const headMap = new Map<string, string>();
  const baseCanonical = new Map<string, string>();
  const headCanonical = new Map<string, string>();
  const register = (
    side: 'base' | 'head',
    canonical: string,
    id: string,
    map: Map<string, string>,
    reverse: Map<string, string>,
  ) => {
    if (
      (map.has(id) && map.get(id) !== canonical) ||
      (reverse.has(canonical) && reverse.get(canonical) !== id)
    ) {
      diagnostics.push({
        code: 'ambiguous_correspondence',
        side,
        canonicalId: canonical,
        packageId: id,
      });
      return;
    }
    map.set(id, canonical);
    reverse.set(canonical, id);
  };
  for (const entry of rawCorrespondence) {
    if (!isRecord(entry)) return invalid();
    const canonical = entry['canonicalId'];
    const baseId = entry['basePackageId'];
    const headId = entry['headPackageId'];
    if (
      !validString(canonical, CANONICAL_ID_LIMIT) ||
      (baseId !== undefined && !validString(baseId, PACKAGE_ID_LIMIT)) ||
      (headId !== undefined && !validString(headId, PACKAGE_ID_LIMIT)) ||
      (baseId === undefined && headId === undefined)
    )
      return invalid();
    if (baseId !== undefined) register('base', canonical, baseId, baseMap, baseCanonical);
    if (headId !== undefined) register('head', canonical, headId, headMap, headCanonical);
  }
  for (const [side, observation, map] of [
    ['base', base, baseMap],
    ['head', head, headMap],
  ] as const) {
    for (const id of observation.members)
      if (!map.has(id)) diagnostics.push({ code: 'unmapped_package', side, packageId: id });
  }
  const removals: CargoOptionalFeatureRemoval[] = [];
  for (const [canonical, baseId] of baseCanonical) {
    const headId = headCanonical.get(canonical);
    if (!headId || !base.members.has(baseId) || !head.members.has(headId)) continue;
    const baseFeatures = base.features.get(baseId);
    const headFeatures = head.features.get(headId);
    if (!baseFeatures || !headFeatures) {
      diagnostics.push({
        code: 'missing_metadata',
        side: !baseFeatures ? 'base' : 'head',
        canonicalId: canonical,
      });
      continue;
    }
    for (const feature of baseFeatures)
      if (!headFeatures.has(feature))
        removals.push({
          package: canonical,
          feature,
          basePackageId: baseId,
          headPackageId: headId,
        });
  }
  const uniqueDiagnostics = [
    ...new Map(diagnostics.map((d) => [JSON.stringify(d), d])).values(),
  ].sort((a, b) =>
    compareNames(
      `${a.code}\0${a.side ?? ''}\0${a.canonicalId ?? ''}\0${a.packageId ?? ''}`,
      `${b.code}\0${b.side ?? ''}\0${b.canonicalId ?? ''}\0${b.packageId ?? ''}`,
    ),
  );
  removals.sort((a, b) => compareNames(`${a.package}\0${a.feature}`, `${b.package}\0${b.feature}`));
  const complete = uniqueDiagnostics.length === 0;
  return {
    adapterVersion: CARGO_OPTIONAL_FEATURE_REMOVAL_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: complete ? 'static_tool' : null,
    status: complete ? 'compared' : 'inconclusive',
    complete,
    diagnostics: uniqueDiagnostics,
    removals: complete ? removals : [],
  };
}
