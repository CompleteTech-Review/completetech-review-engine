import {
  normalizeLicenseObservations,
  type LicenseNormalizationInput,
  type LicenseTree,
} from './license-expression-normalization.js';

/** Static comparison of explicit REUSE file to metadata-source bindings. */
export const REUSE_METADATA_PATH_RETARGET_VERSION = '1.0.0' as const;

export interface ReuseMetadataBinding {
  readonly path: string;
  readonly metadataSource: string;
}

export interface ReuseMetadataDeclaration {
  readonly source: string;
  readonly expression: string;
}

export interface ReuseMetadataInventory {
  readonly files: readonly string[];
  readonly bindings: readonly ReuseMetadataBinding[];
  readonly declarations: readonly ReuseMetadataDeclaration[];
  readonly knownLicenses: readonly string[];
  readonly knownExceptions: readonly string[];
  readonly provenance: LicenseNormalizationInput['provenance'];
  readonly complete: boolean;
}

export interface ReuseMetadataPathRetargetInput {
  readonly before?: ReuseMetadataInventory | null;
  readonly after?: ReuseMetadataInventory | null;
}

export interface ReuseMetadataAttribution {
  readonly metadataSource: string;
  readonly expression: string;
  readonly canonical: string;
  readonly tree: LicenseTree;
}

export type ReuseMetadataDiagnosticCode =
  | 'missing-inventory'
  | 'incomplete-inventory'
  | 'missing-attribution'
  | 'ambiguous-attribution'
  | 'unknown-identifier'
  | 'unsupported-expression';

export interface ReuseMetadataFileDiagnostic {
  readonly path: string;
  readonly side: 'before' | 'after';
  readonly code: Exclude<ReuseMetadataDiagnosticCode, 'missing-inventory' | 'incomplete-inventory'>;
}

export interface ReuseMetadataPathRetargetResult {
  readonly validatorVersion: typeof REUSE_METADATA_PATH_RETARGET_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly unchanged: readonly {
    readonly path: string;
    readonly before: ReuseMetadataAttribution;
    readonly after: ReuseMetadataAttribution;
  }[];
  readonly changed: readonly {
    readonly path: string;
    readonly before: ReuseMetadataAttribution;
    readonly after: ReuseMetadataAttribution;
  }[];
  readonly inconclusive: readonly ReuseMetadataFileDiagnostic[];
  readonly diagnostics: readonly {
    readonly side: 'before' | 'after';
    readonly code: 'missing-inventory' | 'incomplete-inventory';
  }[];
  readonly summary: {
    readonly retainedCount: number;
    readonly unchangedCount: number;
    readonly changedCount: number;
    readonly inconclusiveCount: number;
    readonly unmatchedCount: number;
  };
}

type Effective =
  | { readonly attribution: ReuseMetadataAttribution }
  | { readonly code: ReuseMetadataFileDiagnostic['code'] };

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function hasControl(path: string): boolean {
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function validPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length <= 1024 &&
    path === path.trim() &&
    !path.startsWith('/') &&
    !path.endsWith('/') &&
    !path.includes('\\') &&
    !/^[A-Za-z]:/.test(path) &&
    !hasControl(path) &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function canonicalize(tree: LicenseTree): { canonical: string; tree: LicenseTree } {
  if (tree.type === 'license') return { canonical: tree.id, tree };
  if (tree.type === 'with')
    return {
      canonical: `${tree.license.type === 'license' ? tree.license.id : ''} WITH ${tree.exception}`,
      tree,
    };
  if (tree.type === 'and') return canonicalizeGroup(tree, 'and');
  return canonicalizeGroup(tree, 'or');
}

function canonicalizeGroup(
  root: Extract<LicenseTree, { readonly type: 'and' | 'or' }>,
  operator: 'and' | 'or',
): { canonical: string; tree: LicenseTree } {
  const operands: LicenseTree[] = [];
  const pending: LicenseTree[] = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === operator) pending.push(node.right, node.left);
    else operands.push(node);
  }
  const children = operands.map(canonicalize).sort((a, b) => cmp(a.canonical, b.canonical));
  const canonical = children
    .map((child) =>
      child.tree.type === (operator === 'and' ? 'or' : 'and')
        ? `(${child.canonical})`
        : child.canonical,
    )
    .join(` ${operator.toUpperCase()} `);
  const combined = children
    .slice(1)
    .reduce(
      (left, child): LicenseTree => ({ type: operator, left, right: child.tree }),
      children[0]!.tree,
    );
  return { canonical, tree: combined };
}

function index(
  inventory: ReuseMetadataInventory,
  side: 'before' | 'after',
): Map<string, Effective> {
  if (
    !Array.isArray(inventory.files) ||
    inventory.files.length > 10_000 ||
    !Array.isArray(inventory.bindings) ||
    inventory.bindings.length > 10_000 ||
    !Array.isArray(inventory.declarations) ||
    inventory.declarations.length > 10_000 ||
    typeof inventory.complete !== 'boolean'
  )
    throw new Error('invalid REUSE metadata inventory');
  const files = new Set<string>();
  for (const path of inventory.files) {
    if (!validPath(path) || files.has(path)) throw new Error('invalid REUSE file path');
    files.add(path);
  }
  const normalized = normalizeLicenseObservations({
    observations: inventory.declarations.map((item) => ({
      name: item.source,
      version: 'metadata',
      expression: item.expression,
    })),
    knownLicenses: inventory.knownLicenses,
    knownExceptions: inventory.knownExceptions,
    provenance: inventory.provenance,
  });
  const declarations = new Map<string, ReuseMetadataAttribution | 'ambiguous' | 'invalid'>();
  normalized.packages.forEach((item, i) => {
    const source = inventory.declarations[i]!.source;
    if (!validPath(source)) throw new Error('invalid REUSE metadata source');
    const old = declarations.get(source);
    if (item.status !== 'normalized' || !item.tree) {
      declarations.set(source, 'invalid');
      return;
    }
    const value = canonicalize(item.tree);
    const next: ReuseMetadataAttribution = {
      metadataSource: source,
      expression: item.expression,
      canonical: value.canonical,
      tree: value.tree,
    };
    if (!old) declarations.set(source, next);
    else if (old === 'ambiguous' || old === 'invalid' || old.canonical !== next.canonical)
      declarations.set(source, 'ambiguous');
  });
  const byFile = new Map<string, Set<string>>();
  for (const binding of inventory.bindings) {
    if (!validPath(binding.path) || !validPath(binding.metadataSource))
      throw new Error('invalid REUSE metadata binding');
    if (!files.has(binding.path)) continue;
    const set = byFile.get(binding.path) ?? new Set<string>();
    set.add(binding.metadataSource);
    byFile.set(binding.path, set);
  }
  const result = new Map<string, Effective>();
  for (const path of files) {
    if (!inventory.complete) {
      result.set(path, { code: 'missing-attribution' });
      continue;
    }
    const sources = byFile.get(path);
    if (!sources?.size) {
      result.set(path, { code: 'missing-attribution' });
      continue;
    }
    if (sources.size !== 1) {
      result.set(path, { code: 'ambiguous-attribution' });
      continue;
    }
    const source = [...sources][0]!;
    const declaration = declarations.get(source);
    if (!declaration) result.set(path, { code: 'missing-attribution' });
    else if (declaration === 'ambiguous') result.set(path, { code: 'ambiguous-attribution' });
    else if (declaration === 'invalid') result.set(path, { code: 'unsupported-expression' });
    else result.set(path, { attribution: declaration });
  }
  void side;
  return result;
}

/** Compares only retained exact paths with one normalized effective attribution on each complete side. */
export function compareReuseMetadataPathRetargets(
  input: ReuseMetadataPathRetargetInput,
): ReuseMetadataPathRetargetResult {
  const diagnostics: {
    side: 'before' | 'after';
    code: 'missing-inventory' | 'incomplete-inventory';
  }[] = [];
  if (!input?.before) diagnostics.push({ side: 'before', code: 'missing-inventory' });
  if (!input?.after) diagnostics.push({ side: 'after', code: 'missing-inventory' });
  if (input?.before && !input.before.complete)
    diagnostics.push({ side: 'before', code: 'incomplete-inventory' });
  if (input?.after && !input.after.complete)
    diagnostics.push({ side: 'after', code: 'incomplete-inventory' });
  if (diagnostics.length && diagnostics.some((d) => d.code === 'missing-inventory'))
    return {
      validatorVersion: REUSE_METADATA_PATH_RETARGET_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      unchanged: [],
      changed: [],
      inconclusive: [],
      diagnostics,
      summary: {
        retainedCount: 0,
        unchangedCount: 0,
        changedCount: 0,
        inconclusiveCount: 0,
        unmatchedCount: 0,
      },
    };
  const before = index(input.before!, 'before');
  const after = index(input.after!, 'after');
  const retained = [...before.keys()].filter((path) => after.has(path)).sort(cmp);
  const unchanged: {
    path: string;
    before: ReuseMetadataAttribution;
    after: ReuseMetadataAttribution;
  }[] = [];
  const changed: typeof unchanged = [];
  const inconclusive: ReuseMetadataFileDiagnostic[] = [];
  for (const path of retained) {
    const b = before.get(path)!;
    const a = after.get(path)!;
    if (!('attribution' in b)) inconclusive.push({ path, side: 'before', code: b.code });
    if (!('attribution' in a)) inconclusive.push({ path, side: 'after', code: a.code });
    if (!('attribution' in b) || !('attribution' in a)) continue;
    const record = { path, before: b.attribution, after: a.attribution };
    (b.attribution.canonical === a.attribution.canonical ? unchanged : changed).push(record);
  }
  const level =
    input.before!.provenance.origin === 'executed' && input.after!.provenance.origin === 'executed'
      ? 'static_tool'
      : 'model_inferred';
  return {
    validatorVersion: REUSE_METADATA_PATH_RETARGET_VERSION,
    status: diagnostics.length || inconclusive.length ? 'inconclusive' : 'compared',
    evidenceLevel: level,
    unchanged,
    changed,
    inconclusive,
    diagnostics,
    summary: {
      retainedCount: retained.length,
      unchangedCount: unchanged.length,
      changedCount: changed.length,
      inconclusiveCount: inconclusive.length,
      unmatchedCount: before.size + after.size - retained.length * 2,
    },
  };
}
