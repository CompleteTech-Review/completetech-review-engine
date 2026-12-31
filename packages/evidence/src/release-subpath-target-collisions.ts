/** Compare normalized packed package subpath resolutions under consumer conditions. */
export const RELEASE_SUBPATH_TARGET_COLLISIONS_VERSION = '1.0.0';

const MAX_RESOLUTIONS = 20_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_DIAGNOSTICS = 10_000;
const MAX_DIAGNOSTIC_SUBPATHS = 100_000;

export interface ReleaseSubpathResolution {
  readonly packageName: string;
  readonly profile: string;
  readonly subpath: string;
  readonly status: 'resolved' | 'missing' | 'unresolved';
  /** Packed file path, present only for a resolved entry with a file in the tarball. */
  readonly target?: string;
  /** Deterministic caller-supplied attribution for this resolution record. */
  readonly source: { readonly file: string; readonly line: number };
}

export interface ReleaseSubpathInventory {
  readonly complete: boolean;
  readonly resolutions: readonly ReleaseSubpathResolution[];
}

export interface ReleaseSubpathTargetCollisionInput {
  readonly before: ReleaseSubpathInventory;
  readonly after: ReleaseSubpathInventory;
}

export interface ReleaseSubpathTargetCollisionDiagnostic {
  readonly packageName: string;
  readonly profile: string;
  readonly target: string;
  /** Subpaths converging on this after target, sorted by subpath. */
  readonly subpaths: readonly {
    readonly subpath: string;
    readonly beforeTarget: string;
    readonly source: { readonly file: string; readonly line: number };
  }[];
  /** Distinct before targets retained as partitions for interpreting the routing change. */
  readonly previousTargets: readonly string[];
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};

function label(value: unknown, budget: { characters: number }): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    throw new Error('invalid normalized input');
  budget.characters += value.length;
  if (budget.characters > MAX_TOTAL_CHARACTERS) invalid();
}

type RecordMap = Map<string, ReleaseSubpathResolution>;

function collect(inventory: ReleaseSubpathInventory, budget: { characters: number }): RecordMap {
  if (
    !inventory ||
    typeof inventory !== 'object' ||
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.resolutions) ||
    inventory.resolutions.length > MAX_RESOLUTIONS
  )
    invalid();
  const records: RecordMap = new Map();
  for (const resolution of inventory.resolutions) {
    if (!resolution || typeof resolution !== 'object') invalid();
    label(resolution.packageName, budget);
    label(resolution.profile, budget);
    label(resolution.subpath, budget);
    if (
      resolution.status !== 'resolved' &&
      resolution.status !== 'missing' &&
      resolution.status !== 'unresolved'
    )
      invalid();
    if (!resolution.source || typeof resolution.source !== 'object') invalid();
    label(resolution.source.file, budget);
    if (!Number.isSafeInteger(resolution.source.line) || resolution.source.line < 1) invalid();
    if (resolution.status === 'resolved') {
      label(resolution.target, budget);
    } else if (resolution.target !== undefined) invalid();
    const key = JSON.stringify([resolution.packageName, resolution.profile, resolution.subpath]);
    if (records.has(key)) invalid();
    records.set(key, resolution);
  }
  return records;
}

/** Report new many-to-one routing changes without inferring API compatibility. */
export function compareReleaseSubpathTargetCollisions(input: ReleaseSubpathTargetCollisionInput): {
  readonly comparatorVersion: string;
  readonly conclusive: boolean;
  readonly diagnostics: readonly ReleaseSubpathTargetCollisionDiagnostic[];
} {
  if (!input || typeof input !== 'object') invalid();
  const budget = { characters: 0 };
  const before = collect(input.before, budget);
  const after = collect(input.after, budget);
  if (!input.before.complete || !input.after.complete) {
    return {
      comparatorVersion: RELEASE_SUBPATH_TARGET_COLLISIONS_VERSION,
      conclusive: false,
      diagnostics: [],
    };
  }

  const groups = new Map<string, ReleaseSubpathTargetCollisionDiagnostic['subpaths'][number][]>();
  for (const [key, current] of after) {
    const previous = before.get(key);
    if (
      !previous ||
      previous.status !== 'resolved' ||
      current.status !== 'resolved' ||
      previous.target === undefined ||
      current.target === undefined
    )
      continue;
    const groupId = JSON.stringify([current.packageName, current.profile, current.target]);
    const group = groups.get(groupId) ?? [];
    group.push({ subpath: current.subpath, beforeTarget: previous.target, source: current.source });
    groups.set(groupId, group);
  }

  const candidates: ReleaseSubpathTargetCollisionDiagnostic[] = [];
  let subpathWork = 0;
  for (const [groupId, entries] of groups) {
    const previousTargets = [...new Set(entries.map((entry) => entry.beforeTarget))].sort(
      compareText,
    );
    // At least two formerly distinct partitions must now route to this same file.
    if (previousTargets.length < 2) continue;
    subpathWork += entries.length;
    if (subpathWork > MAX_DIAGNOSTIC_SUBPATHS || candidates.length >= MAX_DIAGNOSTICS) {
      return {
        comparatorVersion: RELEASE_SUBPATH_TARGET_COLLISIONS_VERSION,
        conclusive: false,
        diagnostics: [],
      };
    }
    const [packageName, profile, target] = JSON.parse(groupId) as [string, string, string];
    entries.sort((a, b) => compareText(a.subpath, b.subpath));
    candidates.push({ packageName, profile, target, subpaths: entries, previousTargets });
  }
  candidates.sort(
    (a, b) =>
      compareText(a.packageName, b.packageName) ||
      compareText(a.profile, b.profile) ||
      compareText(a.target, b.target),
  );
  return {
    comparatorVersion: RELEASE_SUBPATH_TARGET_COLLISIONS_VERSION,
    conclusive: true,
    diagnostics: candidates,
  };
}
