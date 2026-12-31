/** Compares caller-normalized dbt selections; it does not parse selectors or execute tests. */
export const DBT_TEST_EXCLUSION_TAGS_VERSION = '1.0.0';
const ITEM_LIMIT = 5000;
const TRACE_LIMIT = 20000;
const TEXT_LIMIT = 512;

export interface DbtTestIdentity {
  readonly uniqueId: string;
  readonly packageName: string;
  readonly name: string;
  readonly modelId: string;
  readonly columnName?: string;
}
export interface DbtTestManifestInventory {
  /** dbt manifest schema version supplied by the caller, such as `v12`. */
  readonly manifestVersion: string;
  readonly tests: readonly DbtTestIdentity[];
}
export interface DbtTestSelectionTrace {
  readonly testId: string;
  /** Normalized selectors that included this test, including indirect paths. */
  readonly includedBy: readonly string[];
  /** Normalized selectors that excluded this test. */
  readonly excludedBy: readonly string[];
}
export interface DbtTestSelectionInventory {
  /** True only when the caller captured the complete selection result and provenance. */
  readonly complete: boolean;
  readonly traces: readonly DbtTestSelectionTrace[];
}
export interface DbtTestSelectionLoss {
  readonly testId: string;
  readonly modelId: string;
  readonly name: string;
  readonly columnName?: string;
  readonly reason: 'excluded' | 'removed-from-manifest';
  readonly includedBy: readonly string[];
  readonly excludedBy: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}
export type DbtTestSelectionDiagnostic =
  | { readonly code: 'incomplete-selection'; readonly side: 'before' | 'after' }
  | { readonly code: 'ambiguous-identity'; readonly identity: string }
  | {
      readonly code: 'incomplete-trace';
      readonly side: 'before' | 'after';
      readonly testId: string;
    }
  | { readonly code: 'moved-column'; readonly beforeTestId: string; readonly afterTestId: string };

/** Compare effective selections from explicit inventories. An empty complete trace is meaningful. */
export function compareDbtTestExclusionTags(input: {
  readonly beforeManifest: DbtTestManifestInventory;
  readonly afterManifest: DbtTestManifestInventory;
  readonly beforeSelection: DbtTestSelectionInventory;
  readonly afterSelection: DbtTestSelectionInventory;
}): {
  readonly validatorVersion: typeof DBT_TEST_EXCLUSION_TAGS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly losses: readonly DbtTestSelectionLoss[];
  readonly diagnostics: readonly DbtTestSelectionDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt test selection input');
  const textOk = (v: unknown): v is string =>
    typeof v === 'string' && v.length > 0 && v.length <= TEXT_LIMIT;
  const idOk = (v: unknown): v is string =>
    textOk(v) &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(v) &&
    !v.split('/').some((p) => !p || p === '.' || p === '..');
  if (!input || typeof input !== 'object') throw invalid();
  const validateManifest = (m: DbtTestManifestInventory) => {
    if (
      !m ||
      typeof m !== 'object' ||
      !textOk(m.manifestVersion) ||
      !Array.isArray(m.tests) ||
      m.tests.length > ITEM_LIMIT
    )
      throw invalid();
    const out = new Map<string, DbtTestIdentity>();
    for (const t of m.tests) {
      if (
        !t ||
        typeof t !== 'object' ||
        Array.isArray(t) ||
        !idOk(t.uniqueId) ||
        !textOk(t.packageName) ||
        !textOk(t.name) ||
        !idOk(t.modelId) ||
        (t.columnName !== undefined && !textOk(t.columnName)) ||
        out.has(t.uniqueId)
      )
        throw invalid();
      out.set(t.uniqueId, t);
    }
    return out;
  };
  const validateSelection = (
    s: DbtTestSelectionInventory,
    manifest: Map<string, DbtTestIdentity>,
    side: 'before' | 'after',
  ) => {
    if (
      !s ||
      typeof s !== 'object' ||
      typeof s.complete !== 'boolean' ||
      !Array.isArray(s.traces) ||
      s.traces.length > ITEM_LIMIT
    )
      throw invalid();
    const out = new Map<string, DbtTestSelectionTrace>();
    let count = 0;
    for (const trace of s.traces) {
      if (
        !trace ||
        typeof trace !== 'object' ||
        Array.isArray(trace) ||
        !idOk(trace.testId) ||
        !manifest.has(trace.testId) ||
        out.has(trace.testId) ||
        !Array.isArray(trace.includedBy) ||
        !Array.isArray(trace.excludedBy)
      )
        throw invalid();
      for (const values of [trace.includedBy, trace.excludedBy]) {
        if (values.some((v: unknown) => !textOk(v)) || new Set(values).size !== values.length)
          throw invalid();
        count += values.length;
      }
      if (count > TRACE_LIMIT) throw invalid();
      out.set(trace.testId, trace);
    }
    return { inventory: s, traces: out, side };
  };
  const before = validateManifest(input.beforeManifest);
  const after = validateManifest(input.afterManifest);
  const b = validateSelection(input.beforeSelection, before, 'before');
  const a = validateSelection(input.afterSelection, after, 'after');
  const diagnostics: DbtTestSelectionDiagnostic[] = [];
  if (!b.inventory.complete) diagnostics.push({ code: 'incomplete-selection', side: 'before' });
  if (!a.inventory.complete) diagnostics.push({ code: 'incomplete-selection', side: 'after' });
  const identity = (t: DbtTestIdentity) =>
    JSON.stringify([t.packageName, t.name, t.modelId, t.columnName ?? null]);
  const group = (m: Map<string, DbtTestIdentity>) => {
    const out = new Map<string, DbtTestIdentity[]>();
    for (const t of m.values()) out.set(identity(t), [...(out.get(identity(t)) ?? []), t]);
    return out;
  };
  const bg = group(before);
  const ag = group(after);
  const losses: DbtTestSelectionLoss[] = [];
  for (const [key, tests] of bg) {
    if (tests.length !== 1 || (ag.get(key)?.length ?? 0) > 1) {
      diagnostics.push({ code: 'ambiguous-identity', identity: key });
      continue;
    }
    const t = tests[0]!;
    const bt = b.traces.get(t.uniqueId);
    if (!bt) {
      diagnostics.push({ code: 'incomplete-trace', side: 'before', testId: t.uniqueId });
      continue;
    }
    if (!b.inventory.complete || !a.inventory.complete) continue;
    if (bt.includedBy.length === 0 || bt.excludedBy.length > 0) continue;
    const matches = ag.get(key) ?? [];
    if (matches.length === 0) {
      const moved = [...after.values()].filter(
        (candidate) =>
          candidate.packageName === t.packageName &&
          candidate.name === t.name &&
          candidate.modelId === t.modelId &&
          candidate.columnName !== t.columnName,
      );
      if (moved.length === 1)
        diagnostics.push({
          code: 'moved-column',
          beforeTestId: t.uniqueId,
          afterTestId: moved[0]!.uniqueId,
        });
      else
        losses.push({
          testId: t.uniqueId,
          modelId: t.modelId,
          name: t.name,
          ...(t.columnName === undefined ? {} : { columnName: t.columnName }),
          reason: 'removed-from-manifest',
          includedBy: [...bt.includedBy].sort(),
          excludedBy: [],
          evidenceLevel: 'model_inferred',
        });
      continue;
    }
    const at = a.traces.get(matches[0]!.uniqueId);
    if (!at) {
      diagnostics.push({ code: 'incomplete-trace', side: 'after', testId: matches[0]!.uniqueId });
      continue;
    }
    if (at.includedBy.length > 0 && at.excludedBy.length === 0) continue;
    losses.push({
      testId: t.uniqueId,
      modelId: t.modelId,
      name: t.name,
      ...(t.columnName === undefined ? {} : { columnName: t.columnName }),
      reason: 'excluded',
      includedBy: [...at.includedBy].sort(),
      excludedBy: [...at.excludedBy].sort(),
      evidenceLevel: 'model_inferred',
    });
  }
  losses.sort((x, y) => x.modelId.localeCompare(y.modelId) || x.testId.localeCompare(y.testId));
  diagnostics.sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
  return {
    validatorVersion: DBT_TEST_EXCLUSION_TAGS_VERSION,
    evidenceLevel: 'model_inferred',
    losses,
    diagnostics,
  };
}
