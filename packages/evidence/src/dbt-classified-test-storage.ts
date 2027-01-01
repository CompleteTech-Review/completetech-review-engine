import {
  projectDbtModelLineage,
  type DbtLineageDiagnostic,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_CLASSIFIED_TEST_STORAGE_VERSION = '1.0.0';
const ID_RE = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/;
const LIMIT = 5000;

export type DbtFailureStorage =
  | { readonly state: 'enabled'; readonly identity: string }
  | { readonly state: 'disabled' }
  | { readonly state: 'unavailable' };

export interface DbtClassifiedTestNode extends DbtManifestNode {
  readonly enabled?: boolean;
  /** Caller-resolved effective setting; identity is opaque and must not contain SQL or connection data. */
  readonly failureStorage?: DbtFailureStorage;
}
export interface DbtClassifiedTestManifest {
  readonly nodes: readonly DbtClassifiedTestNode[];
  readonly sources: readonly DbtManifestSource[];
}
export interface DbtClassifiedTestStorageFinding {
  readonly test_id: string;
  readonly classified_dependency_id: string;
  readonly node_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}
export interface DbtClassifiedTestStorageDiagnostic extends DbtLineageDiagnostic {
  readonly side: 'base' | 'head';
}

/** Finds retained tests whose effective failure-storage setting changes to enabled. */
export function compareDbtClassifiedTestStorage(input: {
  readonly base: DbtClassifiedTestManifest;
  readonly head: DbtClassifiedTestManifest;
  readonly classifiedIds: readonly string[];
}): {
  readonly validatorVersion: typeof DBT_CLASSIFIED_TEST_STORAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtClassifiedTestStorageFinding[];
  readonly diagnostics: readonly DbtClassifiedTestStorageDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt classified test storage input');
  const validManifest = (m: unknown): m is DbtClassifiedTestManifest => {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
    const x = m as DbtClassifiedTestManifest;
    return (
      Array.isArray(x.nodes) &&
      Array.isArray(x.sources) &&
      x.nodes.length + x.sources.length <= LIMIT
    );
  };
  if (
    !input ||
    typeof input !== 'object' ||
    !validManifest(input.base) ||
    !validManifest(input.head) ||
    !Array.isArray(input.classifiedIds) ||
    input.classifiedIds.length > LIMIT ||
    input.classifiedIds.some(
      (id) => typeof id !== 'string' || id.length > 512 || !ID_RE.test(id),
    ) ||
    new Set(input.classifiedIds).size !== input.classifiedIds.length
  )
    throw invalid();

  const index = (m: DbtClassifiedTestManifest) => {
    const map = new Map<string, DbtClassifiedTestNode>();
    for (const n of m.nodes) {
      if (
        !n ||
        typeof n !== 'object' ||
        Array.isArray(n) ||
        typeof n.unique_id !== 'string' ||
        n.unique_id.length > 512 ||
        !ID_RE.test(n.unique_id) ||
        typeof n.resource_type !== 'string' ||
        map.has(n.unique_id) ||
        (n.enabled !== undefined && typeof n.enabled !== 'boolean')
      )
        throw invalid();
      const s = n.failureStorage;
      if (
        s !== undefined &&
        (!s ||
          typeof s !== 'object' ||
          Array.isArray(s) ||
          !['enabled', 'disabled', 'unavailable'].includes(s.state) ||
          (s.state === 'enabled' &&
            (typeof s.identity !== 'string' || !s.identity || s.identity.length > 256)) ||
          (s.state !== 'enabled' && 'identity' in s))
      )
        throw invalid();
      map.set(n.unique_id, n);
    }
    const sources = new Set<string>();
    for (const s of m.sources) {
      if (
        !s ||
        typeof s !== 'object' ||
        Array.isArray(s) ||
        typeof s.unique_id !== 'string' ||
        s.unique_id.length > 512 ||
        !ID_RE.test(s.unique_id) ||
        map.has(s.unique_id) ||
        sources.has(s.unique_id)
      )
        throw invalid();
      sources.add(s.unique_id);
    }
    return { map, sources };
  };
  const base = index(input.base);
  const head = index(input.head);
  const classified = new Set(input.classifiedIds);
  for (const id of classified) {
    const a = base.map.get(id),
      b = head.map.get(id);
    if (
      !(a?.resource_type === 'model' || base.sources.has(id)) &&
      !(b?.resource_type === 'model' || head.sources.has(id))
    )
      throw invalid();
  }

  const diagnostics: DbtClassifiedTestStorageDiagnostic[] = [];
  const testIds = [...head.map.values()]
    .filter(
      (n) => n.resource_type === 'test' && base.map.get(n.unique_id)?.resource_type === 'test',
    )
    .map((n) => n.unique_id)
    .sort();
  const findings: DbtClassifiedTestStorageFinding[] = [];
  const candidates: string[] = [];
  for (const testId of testIds) {
    const before = base.map.get(testId)!,
      after = head.map.get(testId)!;
    for (const [side, n] of [
      ['base', before],
      ['head', after],
    ] as const) {
      if (n.enabled === false) continue;
      if (!n.depends_on || n.depends_on.nodes === undefined)
        diagnostics.push({ side, code: 'incomplete-input', model_id: testId, node_id: testId });
    }
    if (after.enabled === false) continue;
    if (
      before.failureStorage?.state === 'unavailable' ||
      after.failureStorage?.state === 'unavailable' ||
      !before.failureStorage ||
      !after.failureStorage
    ) {
      diagnostics.push({
        side:
          !before.failureStorage || before.failureStorage.state === 'unavailable' ? 'base' : 'head',
        code: 'incomplete-input',
        model_id: testId,
        node_id: testId,
      });
      continue;
    }
    if (after.failureStorage.state !== 'enabled' || before.failureStorage.state === 'enabled')
      continue;

    candidates.push(testId);
  }
  if (candidates.length) {
    // Treat classified models as terminal markers; this preserves the lineage projector's input bound.
    const classifiedModels = new Set(
      [...classified].filter((id) => head.map.get(id)?.resource_type === 'model'),
    );
    const nodes = input.head.nodes
      .filter((n) => !classifiedModels.has(n.unique_id))
      .map((n) =>
        n.resource_type === 'test' && candidates.includes(n.unique_id)
          ? { ...n, resource_type: 'model' }
          : n,
      );
    const projection = projectDbtModelLineage({
      nodes,
      sources: [
        ...input.head.sources,
        ...[...classifiedModels].map((unique_id) => ({ unique_id })),
      ],
      changedModelIds: candidates,
    });
    diagnostics.push(...projection.diagnostics.map((d) => ({ side: 'head' as const, ...d })));
    const best = new Map<string, readonly string[]>();
    for (const p of projection.paths) {
      if (!classified.has(p.source_id)) continue;
      const key = `${p.model_id}\u0000${p.source_id}`;
      const old = best.get(key);
      if (!old || comparePath(p.node_ids, old) < 0) best.set(key, p.node_ids);
    }
    for (const [key, node_ids] of [...best].sort(([a], [b]) => compareId(a, b))) {
      const [test_id, classified_dependency_id] = key.split('\u0000') as [string, string];
      findings.push({
        test_id,
        classified_dependency_id,
        node_ids,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareId(a.side, b.side) ||
      compareId(a.model_id, b.model_id) ||
      compareId(a.code, b.code) ||
      compareId(a.node_id ?? '', b.node_id ?? ''),
  );
  return {
    validatorVersion: DBT_CLASSIFIED_TEST_STORAGE_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics: dedupe(diagnostics),
  };
}

function compareId(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
function comparePath(a: readonly string[], b: readonly string[]) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = compareId(a[i]!, b[i]!);
    if (c) return c;
  }
  return a.length - b.length;
}
function dedupe<T>(items: readonly T[]): T[] {
  return [...new Map(items.map((x) => [JSON.stringify(x), x])).values()];
}
