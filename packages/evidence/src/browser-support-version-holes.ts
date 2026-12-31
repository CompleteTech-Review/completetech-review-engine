/** Offline support changes for a fixed usage inventory and caller-ordered browser versions. */
import {
  checkBrowserSupport,
  type BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserTarget,
  type FeatureUsage,
} from './browser-support-check.js';

export const BROWSER_SUPPORT_VERSION_HOLES_VERSION = '1.0.0';
const LIMIT = 1000;

interface BrowserFamily {
  readonly browser: string;
  readonly versions: readonly string[];
}

interface SupportSnapshot {
  readonly table?: BrowserSupportInput['table'];
  readonly expectedTableRevision?: string;
}

export interface BrowserSupportVersionHolesInput {
  readonly usages: readonly FeatureUsage[];
  readonly families: readonly BrowserFamily[];
  readonly before: SupportSnapshot;
  readonly after: SupportSnapshot;
}

export interface BrowserSupportVersionHole extends FeatureUsage, BrowserFamily {
  readonly leftVersion: string;
  readonly rightVersion: string;
}

export interface UnresolvedBrowserSupport extends Omit<BrowserSupportDiagnostic, 'reason'> {
  readonly side: 'before' | 'after';
  readonly reason: BrowserSupportDiagnostic['reason'] | 'table-revision-mismatch';
}

export interface BrowserSupportVersionHolesResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_SUPPORT_VERSION_HOLES_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly beforeTableRevision: string | null;
    readonly afterTableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly newHoles: readonly BrowserSupportVersionHole[];
  readonly unresolved: readonly UnresolvedBrowserSupport[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function orderedTargets(families: readonly BrowserFamily[]): BrowserTarget[] {
  if (!Array.isArray(families) || families.length > LIMIT) return invalid();
  const targets: BrowserTarget[] = [];
  const seen = new Set<string>();
  for (const family of families) {
    if (!isObject(family) || !Array.isArray(family.versions)) return invalid();
    const { browser, versions } = family;
    if (
      !isIdentifier(browser) ||
      seen.has(browser) ||
      versions.length === 0 ||
      targets.length + versions.length > LIMIT
    )
      return invalid();
    seen.add(browser);
    const seenVersions = new Set<string>();
    for (const version of versions) {
      if (!isIdentifier(version) || seenVersions.has(version)) return invalid();
      seenVersions.add(version);
      targets.push({ browser, version });
    }
  }
  return targets;
}

function checkSnapshot(
  snapshot: SupportSnapshot,
  usages: readonly FeatureUsage[],
  targets: readonly BrowserTarget[],
) {
  if (!isObject(snapshot)) return invalid();
  const { table, expectedTableRevision } = snapshot;
  if (expectedTableRevision !== undefined && !isIdentifier(expectedTableRevision)) return invalid();
  const { diagnostics, provenance } = checkBrowserSupport({
    usages,
    targets,
    ...(table === undefined ? {} : { table }),
  });
  const mismatch =
    expectedTableRevision !== undefined &&
    provenance.tableRevision !== null &&
    expectedTableRevision !== provenance.tableRevision;
  return { diagnostics, provenance, mismatch };
}

type Position = 'supported' | 'lost' | 'other';

function scanFamily(
  family: BrowserFamily,
  usage: FeatureUsage,
  positions: readonly Position[],
  holes: BrowserSupportVersionHole[],
): void {
  const { browser, versions } = family;
  let index = 0;
  while (index < positions.length) {
    if (positions[index] !== 'lost') {
      index++;
      continue;
    }
    const start = index;
    while (positions[index] === 'lost') index++;
    if (positions[start - 1] === 'supported' && positions[index] === 'supported') {
      holes.push({
        feature: usage.feature,
        source: usage.source,
        browser,
        leftVersion: versions[start - 1]!,
        versions: versions.slice(start, index),
        rightVersion: versions[index]!,
      });
    }
  }
}

/** Both checks emit one row per usage and target in the same declared order. */
export function findBrowserSupportVersionHoles(
  input: BrowserSupportVersionHolesInput,
): BrowserSupportVersionHolesResult {
  if (!isObject(input)) return invalid();
  const targets = orderedTargets(input.families);
  const before = checkSnapshot(input.before, input.usages, targets);
  const after = checkSnapshot(input.after, input.usages, targets);
  const beforeTableRevision = before.provenance.tableRevision;
  const afterTableRevision = after.provenance.tableRevision;
  const unresolved: UnresolvedBrowserSupport[] = [];
  const newHoles: BrowserSupportVersionHole[] = [];

  function confirmed(side: 'before' | 'after', index: number, conflict: boolean) {
    const snapshot = side === 'before' ? before : after;
    const row = snapshot.diagnostics[index]!;
    if (snapshot.mismatch || conflict) {
      unresolved.push({
        ...row,
        side,
        status: 'unknown',
        reason: snapshot.mismatch ? 'table-revision-mismatch' : 'conflicting-entries',
      });
    } else if (row.status === 'unknown' || row.status === 'partial' || row.flags.length) {
      unresolved.push({ ...row, side });
    } else {
      return row.status;
    }
    return undefined;
  }

  const positions = after.diagnostics.map((row, index): Position => {
    const prior = before.diagnostics[index]!;
    // A single revision cannot establish two different support states for the same target.
    const conflict =
      beforeTableRevision === afterTableRevision &&
      !before.mismatch &&
      !after.mismatch &&
      !prior.reason.startsWith('missing-') &&
      !row.reason.startsWith('missing-') &&
      (prior.reason !== row.reason || JSON.stringify(prior.flags) !== JSON.stringify(row.flags));
    const previous = confirmed('before', index, conflict);
    const current = confirmed('after', index, conflict);
    if (current === 'supported') return 'supported';
    return current === 'unsupported' && previous === 'supported' ? 'lost' : 'other';
  });

  let offset = 0;
  for (let i = 0; i < input.usages.length; i++) {
    for (const family of input.families) {
      const end = offset + family.versions.length;
      scanFamily(family, after.diagnostics[offset]!, positions.slice(offset, end), newHoles);
      offset = end;
    }
  }

  return {
    provenance: {
      validatorVersion: BROWSER_SUPPORT_VERSION_HOLES_VERSION,
      checkVersion: after.provenance.validatorVersion,
      beforeTableRevision,
      afterTableRevision,
      evidenceLevel: 'static_tool',
    },
    newHoles,
    unresolved,
  };
}
