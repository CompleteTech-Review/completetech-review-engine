/** Offline comparison of resolved Go import module identities across replacements. */
export const GO_IMPORT_REPLACEMENT_DRIFT_VERSION = '1.0.0';

const EDGE_LIMIT = 10000;
const PATH_LIMIT = 512;
const TAG_LIMIT = 64;
const TAG_LENGTH_LIMIT = 128;
const RESULT_LIMIT = 1000;

type Replacement = { readonly path: string; readonly version: string } | null;

export interface GoImportReplacementProfile {
  readonly targetOS: string;
  readonly architecture: string;
  readonly buildTags: readonly string[];
  readonly importScope: 'production' | 'includes-tests';
}

export interface GoImportReplacementEdge {
  readonly profile: GoImportReplacementProfile;
  readonly importingPackage: string;
  readonly packagePath: string;
  readonly originalModule: { readonly path: string; readonly version: string };
  readonly replacement: Replacement;
}

export interface GoImportReplacementInventory {
  readonly complete: boolean;
  readonly edges: readonly GoImportReplacementEdge[];
}

export interface GoImportReplacementDriftInput {
  readonly before: GoImportReplacementInventory;
  readonly after: GoImportReplacementInventory;
}

export interface GoImportReplacementDrift {
  readonly profile: GoImportReplacementProfile;
  readonly importingPackage: string;
  readonly packagePath: string;
  readonly originalModule: { readonly path: string; readonly version: string };
  readonly beforeReplacement: Replacement;
  readonly afterReplacement: Replacement;
  readonly beforeResolvedModule: { readonly path: string; readonly version: string };
  readonly afterResolvedModule: { readonly path: string; readonly version: string };
}

export type GoImportReplacementDriftResult =
  | {
      readonly status: 'complete';
      readonly validatorVersion: typeof GO_IMPORT_REPLACEMENT_DRIFT_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly drifts: readonly GoImportReplacementDrift[];
      readonly truncated: boolean;
    }
  | {
      readonly status: 'inconclusive';
      readonly validatorVersion: typeof GO_IMPORT_REPLACEMENT_DRIFT_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly diagnostics: readonly [{ readonly code: 'inconclusive' }];
    };

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function inconclusive(): GoImportReplacementDriftResult {
  return {
    status: 'inconclusive',
    validatorVersion: GO_IMPORT_REPLACEMENT_DRIFT_VERSION,
    evidenceCeiling: 'static_tool',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

function validPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    /^[A-Za-z0-9_+.-]+$/.test(value)
  );
}

function normalizeProfile(value: unknown): GoImportReplacementProfile | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const profile = value as GoImportReplacementProfile;
  if (
    typeof profile.targetOS !== 'string' ||
    typeof profile.architecture !== 'string' ||
    !/^[A-Za-z0-9_]{1,64}$/.test(profile.targetOS) ||
    !/^[A-Za-z0-9_]{1,64}$/.test(profile.architecture) ||
    (profile.importScope !== 'production' && profile.importScope !== 'includes-tests') ||
    !Array.isArray(profile.buildTags) ||
    profile.buildTags.length > TAG_LIMIT ||
    !profile.buildTags.every(
      (tag) =>
        typeof tag === 'string' &&
        tag.length > 0 &&
        tag.length <= TAG_LENGTH_LIMIT &&
        /^[A-Za-z0-9_.]+$/.test(tag),
    )
  )
    return undefined;
  return {
    targetOS: profile.targetOS,
    architecture: profile.architecture,
    buildTags: [...new Set(profile.buildTags)].sort(compareText),
    importScope: profile.importScope,
  };
}

function profileKey(profile: GoImportReplacementProfile): string {
  return JSON.stringify([
    profile.targetOS,
    profile.architecture,
    profile.buildTags,
    profile.importScope,
  ]);
}

function identity(value: unknown): { path: string; version: string } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as { path?: unknown; version?: unknown };
  if (!validPath(candidate.path) || !validVersion(candidate.version)) return undefined;
  return { path: candidate.path, version: candidate.version };
}

function normalizeInventory(
  input: GoImportReplacementInventory,
): GoImportReplacementEdge[] | undefined {
  if (
    !input ||
    typeof input !== 'object' ||
    input.complete !== true ||
    !Array.isArray(input.edges) ||
    input.edges.length > EDGE_LIMIT
  )
    return undefined;
  const edges: GoImportReplacementEdge[] = [];
  const seen = new Set<string>();
  for (const edge of input.edges) {
    if (!edge || typeof edge !== 'object') return undefined;
    const profile = normalizeProfile(edge.profile);
    const originalModule = identity(edge.originalModule);
    if (
      !profile ||
      !originalModule ||
      !validPath(edge.importingPackage) ||
      !validPath(edge.packagePath)
    )
      return undefined;
    let replacement: Replacement;
    if (edge.replacement === null) replacement = null;
    else {
      const normalized = identity(edge.replacement);
      if (!normalized) return undefined;
      replacement = normalized;
    }
    const key = JSON.stringify([
      profileKey(profile),
      edge.importingPackage,
      edge.packagePath,
      originalModule.path,
    ]);
    if (seen.has(key)) return undefined;
    seen.add(key);
    edges.push({
      profile,
      importingPackage: edge.importingPackage,
      packagePath: edge.packagePath,
      originalModule,
      replacement,
    });
  }
  return edges.sort(
    (a, b) =>
      compareText(profileKey(a.profile), profileKey(b.profile)) ||
      compareText(a.importingPackage, b.importingPackage) ||
      compareText(a.packagePath, b.packagePath) ||
      compareText(a.originalModule.path, b.originalModule.path),
  );
}

function sameReplacement(a: Replacement, b: Replacement): boolean {
  return a === null ? b === null : b !== null && a.path === b.path && a.version === b.version;
}

/** Compares normalized, caller-supplied go list evidence; it never invokes Go or resolves modules. */
export function detectGoImportReplacementDrift(
  input: GoImportReplacementDriftInput,
): GoImportReplacementDriftResult {
  if (!input || typeof input !== 'object') return inconclusive();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  if (!before || !after) return inconclusive();
  const prior = new Map(
    before.map((edge) => [
      JSON.stringify([
        profileKey(edge.profile),
        edge.importingPackage,
        edge.packagePath,
        edge.originalModule.path,
      ]),
      edge,
    ]),
  );
  const drifts: GoImportReplacementDrift[] = [];
  for (const current of after) {
    const key = JSON.stringify([
      profileKey(current.profile),
      current.importingPackage,
      current.packagePath,
      current.originalModule.path,
    ]);
    const previous = prior.get(key);
    if (!previous || sameReplacement(previous.replacement, current.replacement)) continue;
    if (drifts.length >= RESULT_LIMIT) break;
    drifts.push({
      profile: current.profile,
      importingPackage: current.importingPackage,
      packagePath: current.packagePath,
      originalModule: current.originalModule,
      beforeReplacement: previous.replacement,
      afterReplacement: current.replacement,
      beforeResolvedModule: previous.replacement ?? previous.originalModule,
      afterResolvedModule: current.replacement ?? current.originalModule,
    });
  }
  return {
    status: 'complete',
    validatorVersion: GO_IMPORT_REPLACEMENT_DRIFT_VERSION,
    evidenceCeiling: 'static_tool',
    drifts,
    truncated:
      after.filter((edge) => {
        const key = JSON.stringify([
          profileKey(edge.profile),
          edge.importingPackage,
          edge.packagePath,
          edge.originalModule.path,
        ]);
        const previous = prior.get(key);
        return previous !== undefined && !sameReplacement(previous.replacement, edge.replacement);
      }).length > RESULT_LIMIT,
  };
}
