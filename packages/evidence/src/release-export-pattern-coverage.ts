/** Offline coverage check for a documented subset of package export patterns. */
export const RELEASE_EXPORT_PATTERN_COVERAGE_VERSION = '1.0.0';

const MAX_MAPPINGS = 1_000;
const MAX_EXAMPLES = 1_000;
const MAX_CANDIDATES = 5_000;
const MAX_PATH_LENGTH = 512;
const CONDITION_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

export interface ReleaseExportPatternMapping {
  readonly subpath: string;
  readonly condition: string;
  readonly targetPath: string | null;
}

export interface ReleaseExportPatternInventory {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly subpathExamples: readonly string[];
  readonly mappings: readonly ReleaseExportPatternMapping[];
  readonly packedFiles: readonly string[];
}

export interface CompareReleaseExportPatternCoverageInput {
  readonly base: ReleaseExportPatternInventory;
  readonly head: ReleaseExportPatternInventory;
}

export type ReleaseExportPatternCoverageDiagnostic =
  | {
      readonly code: 'lost-exposure';
      readonly packageName: string;
      readonly subpath: string;
      readonly condition: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'missing-target';
      readonly packageName: string;
      readonly subpath: string;
      readonly condition: string;
      readonly targetPath: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-inventory';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unsupported-pattern';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'resource-limit';
      readonly packageName: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface ReleaseExportPatternCoverageResult {
  readonly validatorVersion: typeof RELEASE_EXPORT_PATTERN_COVERAGE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseExportPatternCoverageDiagnostic[];
}

interface Mapping {
  subpath: string;
  condition: string;
  targetPath: string | null;
  star: number;
}
interface Snapshot {
  packageName: string;
  inventoryComplete: boolean;
  examples: string[];
  mappings: Mapping[];
  files: Set<string>;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validPath(value: unknown, allowStar: boolean): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH)
    return invalid();
  const clean = value.startsWith('./') ? value.slice(2) : value;
  const parts = clean.split('/');
  if (
    parts.some(
      (part) =>
        part === '' ||
        part === '.' ||
        part === '..' ||
        (!allowStar && part.includes('*')) ||
        !/^[A-Za-z0-9._*$&-]+$/.test(part),
    )
  )
    return invalid();
  return parts.join('/');
}

function normalize(value: unknown): Snapshot {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const v = value as Record<string, unknown>;
  if (
    typeof v.packageName !== 'string' ||
    !PACKAGE_RE.test(v.packageName) ||
    typeof v.inventoryComplete !== 'boolean' ||
    !Array.isArray(v.subpathExamples) ||
    !Array.isArray(v.mappings) ||
    !Array.isArray(v.packedFiles) ||
    v.subpathExamples.length > MAX_EXAMPLES ||
    v.mappings.length > MAX_MAPPINGS ||
    v.packedFiles.length > 10_000
  )
    return invalid();
  const examples = v.subpathExamples.map((item) => {
    if (
      typeof item !== 'string' ||
      !(item === '.' || /^\.\/[A-Za-z0-9._$&-]+(?:\/[A-Za-z0-9._$&-]+)*$/.test(item))
    )
      return invalid();
    return item;
  });
  if (new Set(examples).size !== examples.length) return invalid();
  const mappings: Mapping[] = v.mappings.map((item) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return invalid();
    const m = item as Record<string, unknown>;
    if (
      typeof m.subpath !== 'string' ||
      typeof m.condition !== 'string' ||
      !CONDITION_RE.test(m.condition) ||
      (m.targetPath !== null && typeof m.targetPath !== 'string')
    )
      return invalid();
    const subpath = m.subpath;
    const stars = [...subpath].filter((c) => c === '*').length;
    if (
      stars > 1 ||
      (subpath !== '.' && !/^\.\/(?:[A-Za-z0-9._*$&-]+)(?:\/[A-Za-z0-9._*$&-]+)*$/.test(subpath))
    )
      return invalid();
    let targetPath: string | null = null;
    if (m.targetPath !== null) {
      if (typeof m.targetPath !== 'string') return invalid();
      targetPath = validPath(m.targetPath, true);
      if (stars === 0 && targetPath.includes('*')) return invalid();
    }
    return { subpath, condition: m.condition, targetPath, star: subpath.indexOf('*') };
  });
  const identities = mappings.map((m) => JSON.stringify([m.subpath, m.condition]));
  if (new Set(identities).size !== identities.length) return invalid();
  const files = v.packedFiles.map((f) => validPath(f, false));
  if (new Set(files).size !== files.length) return invalid();
  return {
    packageName: v.packageName,
    inventoryComplete: v.inventoryComplete,
    examples,
    mappings,
    files: new Set(files),
  };
}

function resolve(
  snapshot: Snapshot,
  subpath: string,
  condition: string,
): { target: string | null; unsupported: boolean } {
  const candidates = snapshot.mappings.filter(
    (m) =>
      m.condition === condition &&
      (m.star < 0
        ? m.subpath === subpath
        : subpath.startsWith(m.subpath.slice(0, m.star)) &&
          subpath.endsWith(m.subpath.slice(m.star + 1)) &&
          subpath.length >= m.subpath.length - 1),
  );
  if (!candidates.length) return { target: null, unsupported: false };
  const specificity = (m: Mapping) => (m.star < 0 ? Number.MAX_SAFE_INTEGER : m.subpath.length - 1);
  candidates.sort((a, b) => specificity(b) - specificity(a));
  const best = candidates[0]!;
  const tied = candidates.filter((m) => specificity(m) === specificity(best));
  if (tied.length !== 1) return { target: null, unsupported: true };
  if (best.targetPath === null) return { target: null, unsupported: false };
  const capture =
    best.star < 0
      ? ''
      : subpath.slice(best.star, subpath.length - (best.subpath.length - best.star - 1));
  return { target: best.targetPath.replaceAll('*', () => capture), unsupported: false };
}

/** Compare bounded public-subpath examples against single-star mappings and exact overrides. */
export function compareReleaseExportPatternCoverage(
  input: CompareReleaseExportPatternCoverageInput,
): ReleaseExportPatternCoverageResult {
  if (input === null || typeof input !== 'object') return invalid();
  const base = normalize(input.base);
  const head = normalize(input.head);
  if (base.packageName !== head.packageName) return invalid();
  const diagnostics: ReleaseExportPatternCoverageDiagnostic[] = [];
  let inconclusive = false;
  for (const [side, snapshot] of [
    ['base', base],
    ['head', head],
  ] as const) {
    if (!snapshot.inventoryComplete) {
      inconclusive = true;
      diagnostics.push({
        code: 'incomplete-inventory',
        packageName: snapshot.packageName,
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }
  const conditions = [
    ...new Set([...base.mappings, ...head.mappings].map((m) => m.condition)),
  ].sort(cmp);
  const examples = [...new Set([...base.examples, ...head.examples])].sort(cmp);
  if (conditions.length * examples.length > MAX_CANDIDATES) {
    inconclusive = true;
    diagnostics.push({
      code: 'resource-limit',
      packageName: base.packageName,
      evidenceLevel: 'static_tool',
    });
  } else if (base.inventoryComplete && head.inventoryComplete) {
    for (const subpath of examples)
      for (const condition of conditions) {
        const before = resolve(base, subpath, condition);
        const after = resolve(head, subpath, condition);
        if (before.unsupported || after.unsupported) {
          inconclusive = true;
          for (const side of (before.unsupported ? ['base'] : []).concat(
            after.unsupported ? ['head'] : [],
          ) as ('base' | 'head')[])
            diagnostics.push({
              code: 'unsupported-pattern',
              packageName: base.packageName,
              side,
              evidenceLevel: 'static_tool',
            });
          continue;
        }
        if (before.target !== null && after.target === null)
          diagnostics.push({
            code: 'lost-exposure',
            packageName: base.packageName,
            subpath,
            condition,
            evidenceLevel: 'static_tool',
          });
        if (after.target !== null && !head.files.has(after.target))
          diagnostics.push({
            code: 'missing-target',
            packageName: base.packageName,
            subpath,
            condition,
            targetPath: after.target,
            evidenceLevel: 'static_tool',
          });
      }
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.code, b.code) ||
      cmp('subpath' in a ? a.subpath : '', 'subpath' in b ? b.subpath : '') ||
      cmp('condition' in a ? a.condition : '', 'condition' in b ? b.condition : '') ||
      cmp('side' in a ? a.side : '', 'side' in b ? b.side : ''),
  );
  return {
    validatorVersion: RELEASE_EXPORT_PATTERN_COVERAGE_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
