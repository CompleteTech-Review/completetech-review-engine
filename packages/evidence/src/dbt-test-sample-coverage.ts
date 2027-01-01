/** Compares caller supplied dbt unit-test fixture witnesses without executing SQL. */
const LIMIT = 5000;
const ID_LIMIT = 512;

export type DbtFixtureValue =
  | { readonly type: 'number'; readonly value: number }
  | { readonly type: 'text'; readonly value: string }
  | { readonly type: 'null' };
export type DbtBoundary =
  | {
      readonly operator: 'eq';
      readonly value: DbtFixtureValue & { readonly type: 'number' | 'text' };
    }
  | {
      readonly operator: 'lt' | 'lte' | 'gt' | 'gte';
      readonly value: DbtFixtureValue & { readonly type: 'number' | 'text' };
    };
export interface DbtUnitTestInput {
  readonly testId: string;
  readonly inputId: string;
  readonly fixtureId: string;
  readonly outputIdentity: string;
  readonly columns: readonly { readonly name: string; readonly type: 'number' | 'text' }[];
  readonly rows: readonly Readonly<Record<string, DbtFixtureValue>>[];
  readonly complete: boolean;
}
export interface DbtBoundaryCase {
  readonly id: string;
  readonly testId: string;
  readonly inputId: string;
  readonly column: string;
  readonly boundary: DbtBoundary;
}
export interface DbtTestSampleInventory {
  readonly tests: readonly DbtUnitTestInput[];
  readonly cases: readonly DbtBoundaryCase[];
  readonly complete: boolean;
}
export interface DbtTestSampleFinding {
  readonly test_id: string;
  readonly case_id: string;
  readonly missing: readonly ('equal' | 'below' | 'above')[];
  readonly evidenceLevel: 'model_inferred';
}
export interface DbtTestSampleDiagnostic {
  readonly test_id: string;
  readonly case_id: string;
  readonly reason:
    | 'incomplete-fixture'
    | 'missing-column'
    | 'null-value'
    | 'unsupported-comparison'
    | 'missing-test-or-input'
    | 'changed-output'
    | 'changed-fixture';
  readonly evidenceLevel: 'model_inferred';
}

const invalid = () => new Error('invalid dbt test sample coverage input');
const plain = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
const norm = (x: unknown): string | null =>
  typeof x === 'string' && x.trim().length > 0 && x.length <= ID_LIMIT
    ? x.normalize('NFC').trim()
    : null;
const cmp = (a: number | string, b: number | string): number =>
  typeof a === typeof b ? (a < b ? -1 : a > b ? 1 : 0) : NaN;

/** Finds lost equal/below/above witnesses in retained named fixtures. Results contain identifiers only. */
export function compareDbtTestSampleCoverage(input: {
  readonly base: DbtTestSampleInventory;
  readonly head: DbtTestSampleInventory;
}): {
  readonly findings: readonly DbtTestSampleFinding[];
  readonly diagnostics: readonly DbtTestSampleDiagnostic[];
  readonly evidenceLevel: 'model_inferred';
} {
  if (!plain(input)) throw invalid();
  const parse = (inv: DbtTestSampleInventory) => {
    if (
      !plain(inv) ||
      typeof inv.complete !== 'boolean' ||
      !Array.isArray(inv.tests) ||
      !Array.isArray(inv.cases) ||
      inv.tests.length > LIMIT ||
      inv.cases.length > LIMIT
    )
      throw invalid();
    const tests = new Map<string, DbtUnitTestInput>();
    for (const t of inv.tests) {
      if (!plain(t)) throw invalid();
      const tid = norm(t.testId),
        iid = norm(t.inputId),
        fid = norm(t.fixtureId),
        oid = norm(t.outputIdentity);
      if (
        !tid ||
        !iid ||
        !fid ||
        !oid ||
        typeof t.complete !== 'boolean' ||
        !Array.isArray(t.columns) ||
        !Array.isArray(t.rows) ||
        t.rows.length > LIMIT
      )
        throw invalid();
      const key = `${tid}\0${iid}`;
      if (tests.has(key)) throw invalid();
      const cols = new Map<string, string>();
      for (const c of t.columns) {
        if (
          !plain(c) ||
          !norm(c.name) ||
          (c.type !== 'number' && c.type !== 'text') ||
          cols.has(norm(c.name)!)
        )
          throw invalid();
        cols.set(norm(c.name)!, c.type);
      }
      for (const row of t.rows) {
        if (!plain(row)) throw invalid();
        for (const [name, value] of Object.entries(row)) {
          if (
            !cols.has(norm(name) ?? '') ||
            !plain(value) ||
            (value.type === 'number' &&
              (typeof value.value !== 'number' || !Number.isFinite(value.value))) ||
            (value.type === 'text' && typeof value.value !== 'string') ||
            (value.type !== 'number' && value.type !== 'text' && value.type !== 'null')
          )
            throw invalid();
          if (value.type !== 'null' && cols.get(norm(name)!) !== value.type) throw invalid();
        }
      }
      tests.set(key, t as unknown as DbtUnitTestInput);
    }
    const cases = new Map<string, DbtBoundaryCase>();
    for (const c of inv.cases) {
      const candidate = c as unknown as DbtBoundaryCase;
      if (
        !plain(c) ||
        !norm(candidate.id) ||
        !norm(candidate.testId) ||
        !norm(candidate.inputId) ||
        !norm(candidate.column) ||
        !plain(candidate.boundary) ||
        !['eq', 'lt', 'lte', 'gt', 'gte'].includes(candidate.boundary.operator) ||
        !plain(candidate.boundary.value) ||
        !['number', 'text'].includes(candidate.boundary.value.type) ||
        (candidate.boundary.value.type === 'number'
          ? typeof candidate.boundary.value.value !== 'number' ||
            !Number.isFinite(candidate.boundary.value.value)
          : typeof candidate.boundary.value.value !== 'string')
      )
        throw invalid();
      const id = norm(candidate.id)!;
      if (cases.has(id)) throw invalid();
      cases.set(id, candidate);
    }
    return { inv, tests, cases };
  };
  const b = parse(input.base),
    h = parse(input.head);
  const findings: DbtTestSampleFinding[] = [],
    diagnostics: DbtTestSampleDiagnostic[] = [];
  for (const [caseId, c] of b.cases) {
    const testId = norm(c.testId)!,
      inputId = norm(c.inputId)!,
      key = `${testId}\0${inputId}`;
    const before = b.tests.get(key),
      after = h.tests.get(key);
    const diag = (reason: DbtTestSampleDiagnostic['reason']) =>
      diagnostics.push({
        test_id: testId,
        case_id: caseId,
        reason,
        evidenceLevel: 'model_inferred',
      });
    if (!before || !after) {
      diag('missing-test-or-input');
      continue;
    }
    if (norm(before.fixtureId) !== norm(after.fixtureId)) {
      diag('changed-fixture');
      continue;
    }
    if (before.outputIdentity !== after.outputIdentity) {
      diag('changed-output');
      continue;
    }
    if (!b.inv.complete || !h.inv.complete || !before.complete || !after.complete) {
      diag('incomplete-fixture');
      continue;
    }
    const col = norm(c.column)!;
    if (
      !before.columns.some((x) => norm(x.name) === col) ||
      !after.columns.some((x) => norm(x.name) === col)
    ) {
      diag('missing-column');
      continue;
    }
    if (
      c.boundary.value.type !== before.columns.find((x) => norm(x.name) === col)?.type ||
      c.boundary.value.type !== after.columns.find((x) => norm(x.name) === col)?.type ||
      (c.boundary.value.type === 'text' && c.boundary.operator !== 'eq')
    ) {
      diag('unsupported-comparison');
      continue;
    }
    const witness = (t: DbtUnitTestInput) => {
      const vals = t.rows
        .map((r) => r[col])
        .filter(
          (v): v is Exclude<DbtFixtureValue, { type: 'null' }> =>
            v !== undefined && v.type !== 'null',
        );
      if (t.rows.some((r) => r[col]?.type === 'null')) return null;
      return vals
        .map((v) => {
          const n = cmp(v.value, c.boundary.value.value);
          if (Number.isNaN(n)) return null;
          if (c.boundary.operator === 'eq') return n === 0 ? 'equal' : null;
          return n < 0 ? 'below' : n > 0 ? 'above' : null;
        })
        .filter((x): x is 'equal' | 'below' | 'above' => x !== null);
    };
    const bw = witness(before),
      hw = witness(after);
    if (bw === null || hw === null) {
      diag('null-value');
      continue;
    }
    const missing = (['equal', 'below', 'above'] as const).filter(
      (x) => bw.includes(x) && !hw.includes(x),
    );
    if (missing.length)
      findings.push({ test_id: testId, case_id: caseId, missing, evidenceLevel: 'model_inferred' });
  }
  findings.sort((a, b) => a.test_id.localeCompare(b.test_id) || a.case_id.localeCompare(b.case_id));
  diagnostics.sort(
    (a, b) =>
      a.test_id.localeCompare(b.test_id) ||
      a.case_id.localeCompare(b.case_id) ||
      a.reason.localeCompare(b.reason),
  );
  return { findings, diagnostics, evidenceLevel: 'model_inferred' };
}
