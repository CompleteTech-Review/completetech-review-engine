import { compareGoImportCycles, type GoImportRevision } from './go-import-graph.js';
import type { ImportCycle } from './import-cycle-delta.js';

const PROFILE_LIMIT = 64;
const TAG_LIMIT = 64;
const TAG_LENGTH_LIMIT = 128;

export interface GoBuildProfile {
  readonly targetOS: string;
  readonly architecture: string;
  readonly buildTags: readonly string[];
}

export interface GoProfileObservation extends GoBuildProfile {
  readonly revision: GoImportRevision;
}

export interface GoBuildProfileCycle {
  readonly profile: GoBuildProfile;
  readonly status: 'complete' | 'inconclusive' | 'missing-counterpart';
  readonly cycles?: readonly ImportCycle[];
  readonly diagnostic?: 'inconclusive' | 'missing-counterpart' | 'conflicting-duplicate';
}

export interface GoBuildProfileCycleResult {
  readonly evidenceCeiling: 'static_tool';
  readonly profiles: readonly GoBuildProfileCycle[];
  readonly diagnostics?: readonly ['invalid-input'];
}

function validTarget(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_]+$/.test(value) && value.length <= 64;
}

function normalizedProfile(observation: GoProfileObservation): GoBuildProfile | undefined {
  if (!observation || typeof observation !== 'object') return undefined;
  if (!validTarget(observation.targetOS) || !validTarget(observation.architecture))
    return undefined;
  if (!Array.isArray(observation.buildTags) || observation.buildTags.length > TAG_LIMIT)
    return undefined;
  if (
    !observation.buildTags.every(
      (tag) =>
        typeof tag === 'string' &&
        tag.length > 0 &&
        tag.length <= TAG_LENGTH_LIMIT &&
        /^[A-Za-z0-9_.]+$/.test(tag),
    )
  )
    return undefined;
  return {
    targetOS: observation.targetOS,
    architecture: observation.architecture,
    buildTags: [...new Set(observation.buildTags)].sort(),
  };
}

function key(profile: GoBuildProfile): string {
  return JSON.stringify([profile.targetOS, profile.architecture, profile.buildTags]);
}

function revisionFingerprint(revision: GoImportRevision): string {
  if (!revision || typeof revision !== 'object' || !revision.inventory) return 'invalid';
  const packages = Array.isArray(revision.inventory.packages)
    ? revision.inventory.packages
        .map((row) => ({
          importPath: row?.importPath,
          imports: Array.isArray(row?.imports) ? [...row.imports].sort() : row?.imports,
          error: row?.error,
        }))
        .sort((a, b) => String(a.importPath).localeCompare(String(b.importPath)))
    : revision.inventory.packages;
  return JSON.stringify({
    complete: revision.inventory.complete,
    packages,
    inScope: Array.isArray(revision.inScope) ? [...revision.inScope].sort() : revision.inScope,
    externalDependencies: Array.isArray(revision.externalDependencies)
      ? [...revision.externalDependencies].sort()
      : revision.externalDependencies,
  });
}

function collect(observations: readonly GoProfileObservation[]):
  | Map<
      string,
      {
        profile: GoBuildProfile;
        revision?: GoImportRevision;
        conflict: boolean;
      }
    >
  | undefined {
  if (!Array.isArray(observations) || observations.length > PROFILE_LIMIT) return undefined;
  const profiles = new Map<
    string,
    { profile: GoBuildProfile; revision?: GoImportRevision; conflict: boolean }
  >();
  for (const observation of observations) {
    const profile = normalizedProfile(observation);
    if (!profile) return undefined;
    const profileKey = key(profile);
    const existing = profiles.get(profileKey);
    if (existing) {
      if (revisionFingerprint(existing.revision!) !== revisionFingerprint(observation.revision))
        existing.conflict = true;
    } else {
      profiles.set(profileKey, { profile, revision: observation.revision, conflict: false });
    }
  }
  return profiles;
}

/** Compares independently observed Go build profiles without invoking Go or inferring tags. */
export function compareGoBuildProfileCycles(input: {
  readonly base: readonly GoProfileObservation[];
  readonly head: readonly GoProfileObservation[];
}): GoBuildProfileCycleResult {
  if (!input || typeof input !== 'object')
    return { evidenceCeiling: 'static_tool', profiles: [], diagnostics: ['invalid-input'] };
  let base: ReturnType<typeof collect>;
  let head: ReturnType<typeof collect>;
  try {
    base = collect(input.base);
    head = collect(input.head);
  } catch {
    return { evidenceCeiling: 'static_tool', profiles: [], diagnostics: ['invalid-input'] };
  }
  if (!base || !head)
    return { evidenceCeiling: 'static_tool', profiles: [], diagnostics: ['invalid-input'] };
  const profiles: GoBuildProfileCycle[] = [];
  const keys = [...new Set([...base.keys(), ...head.keys()])].sort();
  for (const profileKey of keys) {
    const left = base.get(profileKey);
    const right = head.get(profileKey);
    const profile = left?.profile ?? right!.profile;
    if (!left || !right) {
      profiles.push({ profile, status: 'missing-counterpart', diagnostic: 'missing-counterpart' });
      continue;
    }
    if (left.conflict || right.conflict) {
      profiles.push({ profile, status: 'inconclusive', diagnostic: 'conflicting-duplicate' });
      continue;
    }
    const result = compareGoImportCycles({ base: left.revision!, head: right.revision! });
    if (result.status === 'complete')
      profiles.push({ profile, status: 'complete', cycles: result.cycles });
    else profiles.push({ profile, status: 'inconclusive', diagnostic: 'inconclusive' });
  }
  return { evidenceCeiling: 'static_tool', profiles };
}
