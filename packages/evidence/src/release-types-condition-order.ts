/** Offline detection of declaration branches shadowed by ordered runtime conditions. */
export const RELEASE_TYPES_CONDITION_ORDER_VERSION = '1.0.0';

const MAX_BRANCHES = 2_000;
const MAX_DEPTH = 32;
const MAX_CONDITIONS = 128;
const MAX_TEXT = 512;
const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SUBPATH_RE = /^(?:\.|\.\/[A-Za-z0-9_-][A-Za-z0-9_./-]*)$/;
const CONDITION_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const PATH_RE = /^(?:\.\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;

export type ReleaseTypesExportNode =
  | { readonly targetPath: string; readonly targetKind: 'declaration' | 'runtime' }
  | {
      readonly branches: readonly {
        readonly condition: string;
        readonly node: ReleaseTypesExportNode;
      }[];
    };

export interface ReleaseTypesConditionSnapshot {
  readonly complete: boolean;
  readonly tree: ReleaseTypesExportNode;
  readonly source: { readonly file: string; readonly line: number };
}

export interface CompareReleaseTypesConditionOrderInput {
  readonly packageName: string;
  readonly subpath: string;
  readonly before: ReleaseTypesConditionSnapshot;
  readonly after: ReleaseTypesConditionSnapshot;
  /** Ordered export-tree conditions eligible while selecting a declaration target. */
  readonly typeConditions: readonly string[];
  /** Ordered export-tree conditions eligible for runtime resolution. */
  readonly runtimeConditions: readonly string[];
}

export interface ReleaseTypesConditionOrderFinding {
  readonly packageName: string;
  readonly subpath: string;
  readonly previousDeclaration: string;
  readonly shadowingRuntime: string;
  readonly runtimeTarget: string;
  readonly source: { readonly file: string; readonly line: number };
  readonly evidenceLevel: 'static_tool';
}

export interface ReleaseTypesConditionOrderResult {
  readonly validatorVersion: typeof RELEASE_TYPES_CONDITION_ORDER_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly {
    readonly code: 'incomplete-tree';
    readonly side: 'before' | 'after';
    readonly evidenceLevel: 'static_tool';
  }[];
  readonly findings: readonly ReleaseTypesConditionOrderFinding[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function validateSnapshot(
  value: unknown,
  budget: { branches: number },
): ReleaseTypesConditionSnapshot {
  if (!isObject(value) || typeof value.complete !== 'boolean' || !isObject(value.source))
    return invalid();
  const { file, line } = value.source;
  if (
    typeof file !== 'string' ||
    !file.trim() ||
    file.length > MAX_TEXT ||
    [...file].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    !Number.isSafeInteger(line) ||
    (line as number) < 1
  )
    return invalid();
  const visit = (node: unknown, depth: number): ReleaseTypesExportNode => {
    if (depth > MAX_DEPTH || !isObject(node)) return invalid();
    if ('targetPath' in node) {
      if (
        typeof node.targetPath !== 'string' ||
        node.targetPath.length > MAX_TEXT ||
        !PATH_RE.test(node.targetPath) ||
        node.targetPath
          .replace(/^\.\//, '')
          .split('/')
          .some((part) => part === '.' || part === '..') ||
        (node.targetKind !== 'declaration' && node.targetKind !== 'runtime')
      )
        return invalid();
      return { targetPath: node.targetPath.replace(/^\.\//, ''), targetKind: node.targetKind };
    }
    if (!Array.isArray(node.branches) || node.branches.length === 0) return invalid();
    const seen = new Set<string>();
    const branches = node.branches.map((raw) => {
      if (
        ++budget.branches > MAX_BRANCHES ||
        !isObject(raw) ||
        typeof raw.condition !== 'string' ||
        !CONDITION_RE.test(raw.condition) ||
        seen.has(raw.condition)
      )
        return invalid();
      seen.add(raw.condition);
      return { condition: raw.condition, node: visit(raw.node, depth + 1) };
    });
    return { branches };
  };
  return {
    complete: value.complete,
    tree: visit(value.tree, 0),
    source: { file, line: line as number },
  };
}

function selection(
  tree: ReleaseTypesExportNode,
  conditions: ReadonlySet<string>,
): { condition: string; targetPath: string; targetKind: 'declaration' | 'runtime' } | undefined {
  let node = tree;
  let condition = 'default';
  while ('branches' in node) {
    const branch = node.branches.find(
      (entry) => entry.condition === 'default' || conditions.has(entry.condition),
    );
    if (!branch) return undefined;
    condition = branch.condition;
    node = branch.node;
  }
  return {
    condition,
    targetPath: node.targetPath.replace(/^\.\//, ''),
    targetKind: node.targetKind,
  };
}

/** Compare caller-normalized ordered export trees without reading package files. */
export function compareReleaseTypesConditionOrder(
  input: CompareReleaseTypesConditionOrderInput,
): ReleaseTypesConditionOrderResult {
  if (
    !isObject(input) ||
    typeof input.packageName !== 'string' ||
    !PACKAGE_NAME_RE.test(input.packageName) ||
    typeof input.subpath !== 'string' ||
    !SUBPATH_RE.test(input.subpath) ||
    !Array.isArray(input.typeConditions) ||
    !Array.isArray(input.runtimeConditions)
  )
    return invalid();
  const normalizeConditions = (values: readonly string[], allowTypes: boolean): Set<string> => {
    if (values.length > MAX_CONDITIONS) return invalid();
    const set = new Set<string>();
    for (const value of values) {
      if (
        typeof value !== 'string' ||
        !CONDITION_RE.test(value) ||
        set.has(value) ||
        (!allowTypes && value === 'types')
      )
        return invalid();
      set.add(value);
    }
    return set;
  };
  const types = normalizeConditions(input.typeConditions, true);
  const runtimeConditions = normalizeConditions(input.runtimeConditions, false);
  const budget = { branches: 0 };
  const before = validateSnapshot(input.before, budget);
  const after = validateSnapshot(input.after, budget);
  const diagnostics: ReleaseTypesConditionOrderResult['diagnostics'][number][] = [];
  if (!before.complete)
    diagnostics.push({ code: 'incomplete-tree', side: 'before', evidenceLevel: 'static_tool' });
  if (!after.complete)
    diagnostics.push({ code: 'incomplete-tree', side: 'after', evidenceLevel: 'static_tool' });
  const findings: ReleaseTypesConditionOrderFinding[] = [];
  if (before.complete && after.complete && types.has('types')) {
    const oldDecl = selection(before.tree, types);
    const newDecl = selection(after.tree, types);
    const oldRuntime = selection(before.tree, runtimeConditions);
    const newRuntime = selection(after.tree, runtimeConditions);
    if (
      oldDecl?.targetKind === 'declaration' &&
      newDecl?.targetKind === 'runtime' &&
      oldRuntime?.targetKind === 'runtime' &&
      newRuntime?.targetKind === 'runtime' &&
      oldRuntime.targetPath === newRuntime.targetPath
    ) {
      findings.push({
        packageName: input.packageName,
        subpath: input.subpath,
        previousDeclaration: oldDecl.targetPath,
        shadowingRuntime: newDecl.condition,
        runtimeTarget: newRuntime.targetPath,
        source: after.source,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: RELEASE_TYPES_CONDITION_ORDER_VERSION,
    status: diagnostics.length ? 'inconclusive' : 'complete',
    diagnostics,
    findings,
  };
}
