import {
  checkReleaseEntryPointTargets,
  type ReleaseEntryPointDiagnostic,
} from './release-entrypoint-targets.js';

/** Offline comparison of complete public package export maps. */
export const RELEASE_SUBPATH_REMOVAL_VERSION = '1.0.0';

export interface ReleaseSubpathInventory {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly targets: readonly {
    readonly subpath: string;
    readonly condition: string;
    readonly targetPath: string | null;
    readonly unresolvedPattern?: boolean;
  }[];
  readonly packedFiles: readonly string[];
  readonly unresolvedPatterns?: boolean;
}

export interface CompareReleaseSubpathRemovalInput {
  readonly base: ReleaseSubpathInventory;
  readonly head: ReleaseSubpathInventory;
}

export type ReleaseSubpathRemovalDiagnostic =
  | {
      readonly code: 'removed-subpath';
      readonly packageName: string;
      readonly subpath: string;
      readonly evidenceLevel: 'static_tool';
    }
  | ReleaseEntryPointDiagnostic;

export interface ReleaseSubpathRemovalResult {
  readonly validatorVersion: typeof RELEASE_SUBPATH_REMOVAL_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseSubpathRemovalDiagnostic[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const concreteSubpath =
  /^(?:\.|\.\/[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)$/;
const patternSubpath =
  /^(?:\.|\.\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*|\*)+(?:\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*|\*)+)*)$/;
const normalizeSubpath = (subpath: string): string => (subpath === './' ? '.' : subpath);

function validateShape(value: unknown): asserts value is ReleaseSubpathInventory {
  if (!isObject(value) || !Array.isArray(value.targets))
    throw new Error('invalid normalized input');
  if (value.targets.length > 1000) throw new Error('invalid normalized input');
  const seen = new Set<string>();
  for (let i = 0; i < value.targets.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value.targets, i))
      throw new Error('invalid normalized input');
    const entry = value.targets[i];
    if (!isObject(entry) || typeof entry.subpath !== 'string')
      throw new Error('invalid normalized input');
    const subpath = normalizeSubpath(entry.subpath);
    const patterned = subpath.includes('*');
    if (!(patterned ? patternSubpath : concreteSubpath).test(subpath))
      throw new Error('invalid normalized input');
    const identity = JSON.stringify([subpath, entry.condition]);
    if (seen.has(identity)) throw new Error('invalid normalized input');
    seen.add(identity);
    if (entry.targetPath !== null && typeof entry.targetPath !== 'string')
      throw new Error('invalid normalized input');
    if (entry.unresolvedPattern !== undefined && typeof entry.unresolvedPattern !== 'boolean') {
      throw new Error('invalid normalized input');
    }
  }
}

/** Compare public subpath identity only; target movement does not remove an export. */
export function compareReleaseSubpathRemoval(
  input: CompareReleaseSubpathRemovalInput,
): ReleaseSubpathRemovalResult {
  if (!isObject(input)) throw new Error('invalid normalized input');
  validateShape(input.base);
  validateShape(input.head);

  const hasUnsupportedResolution = [input.base, input.head].some(
    (snapshot) =>
      snapshot.unresolvedPatterns === true ||
      snapshot.targets.some(
        (entry) => entry.unresolvedPattern === true || entry.subpath.includes('*'),
      ),
  );

  // Validate blocked entries separately, so their placeholder cannot affect the
  // real packed-file inventory or hide a missing target.
  const toValidated = (snapshot: ReleaseSubpathInventory): ReleaseSubpathInventory => ({
    ...snapshot,
    unresolvedPatterns:
      snapshot.unresolvedPatterns === true ||
      snapshot.targets.some((e) => e.subpath.includes('*') || e.unresolvedPattern === true),
    targets: snapshot.targets
      .filter((entry) => !entry.subpath.includes('*') && entry.targetPath !== null)
      .map((entry) => ({
        ...entry,
        subpath: normalizeSubpath(entry.subpath),
        unresolvedPattern: false,
      })),
  });
  const validateBlocked = (snapshot: ReleaseSubpathInventory): void => {
    const blocked: ReleaseSubpathInventory = {
      ...snapshot,
      targets: snapshot.targets
        .filter((entry) => !entry.subpath.includes('*') && entry.targetPath === null)
        .map((entry) => ({
          ...entry,
          subpath: normalizeSubpath(entry.subpath),
          targetPath: '__release_subpath_blocked.js',
          unresolvedPattern: false,
        })),
      packedFiles: ['__release_subpath_blocked.js'],
    };
    checkReleaseEntryPointTargets({ base: blocked, head: blocked });
  };
  validateBlocked(input.base);
  validateBlocked(input.head);
  const base = toValidated(input.base);
  const head = toValidated(input.head);
  const validated = checkReleaseEntryPointTargets({ base, head });

  const diagnostics: ReleaseSubpathRemovalDiagnostic[] = [...validated.diagnostics];
  if (base.inventoryComplete && head.inventoryComplete && !hasUnsupportedResolution) {
    const headSubpaths = new Set(
      input.head.targets
        .filter((entry) => entry.targetPath !== null)
        .map((entry) => normalizeSubpath(entry.subpath)),
    );
    const removed = new Set<string>();
    for (const entry of input.base.targets) {
      const subpath = normalizeSubpath(entry.subpath);
      if (entry.targetPath !== null && !subpath.includes('*') && !headSubpaths.has(subpath))
        removed.add(subpath);
    }
    for (const subpath of removed) {
      diagnostics.push({
        code: 'removed-subpath',
        packageName: input.base.packageName,
        subpath,
        evidenceLevel: 'static_tool',
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare('subpath' in a ? a.subpath : '', 'subpath' in b ? b.subpath : '') ||
      compare('condition' in a ? a.condition : '', 'condition' in b ? b.condition : ''),
  );

  return {
    validatorVersion: RELEASE_SUBPATH_REMOVAL_VERSION,
    status:
      hasUnsupportedResolution || validated.status === 'inconclusive' ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
