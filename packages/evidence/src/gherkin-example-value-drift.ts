import type { GherkinOutlineStep, GherkinExampleBindingRow } from './gherkin-example-bindings.js';
import type { RequirementTraceReference } from './requirement-trace-links.js';

/** Bounded comparison of retained, independently identified Gherkin example rows. */
export const GHERKIN_EXAMPLE_VALUE_DRIFT_VERSION = '1.0.0';

export interface GherkinValueDriftRow extends GherkinExampleBindingRow {
  readonly identity: string;
}

export interface GherkinValueDriftExamples {
  readonly line: number;
  readonly identity: string;
  readonly name?: string;
  readonly references?: readonly RequirementTraceReference[];
  readonly headers: readonly string[];
  readonly rows: readonly GherkinValueDriftRow[];
}

export interface GherkinValueDriftOutline {
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly RequirementTraceReference[];
  readonly steps: readonly GherkinOutlineStep[];
  readonly examples: readonly GherkinValueDriftExamples[];
}

export interface GherkinExampleValueDriftFinding {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly rowIdentity: string;
  readonly requirement: RequirementTraceReference;
  readonly placeholders: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

const LIMIT = 10000;
const INVALID_INPUT = 'Invalid gherkin example value drift input';
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const line = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const refValid = (value: unknown): value is RequirementTraceReference => {
  if (!value || typeof value !== 'object') return false;
  const ref = value as Partial<RequirementTraceReference>;
  return (
    (ref.kind === 'issue' || ref.kind === 'project_requirement') &&
    text(ref.identifier, 256) &&
    /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(ref.identifier) &&
    ref.identifier.includes('/')
  );
};
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);

function uniqueHeaderIndices(headers: readonly string[]): Map<string, number> {
  const indices = new Map<string, number>();
  headers.forEach((header, index) => {
    indices.set(header, indices.has(header) ? -1 : index);
  });
  return indices;
}

function indexRows(outlines: readonly GherkinValueDriftOutline[]) {
  const indexed = new Map<
    string,
    {
      outline: GherkinValueDriftOutline;
      block: GherkinValueDriftExamples;
      row: GherkinValueDriftRow;
      refs: RequirementTraceReference[];
    }[]
  >();
  let steps = 0,
    rows = 0,
    cells = 0,
    placeholders = 0,
    refsCount = 0,
    examplesCount = 0,
    headersCount = 0;
  for (const outline of outlines) {
    if (
      !outline ||
      !pathValid(outline.path) ||
      !line(outline.line) ||
      !text(outline.name, 256) ||
      !Array.isArray(outline.references) ||
      !Array.isArray(outline.steps) ||
      !Array.isArray(outline.examples)
    )
      throw new Error(INVALID_INPUT);
    refsCount += outline.references.length;
    steps += outline.steps.length;
    if (refsCount > LIMIT || steps > LIMIT) throw new Error(INVALID_INPUT);
    const outlineRefs = outline.references;
    for (const step of outline.steps) {
      if (!step || !line(step.line) || !text(step.text, 1024) || !Array.isArray(step.placeholders))
        throw new Error(INVALID_INPUT);
      placeholders += step.placeholders.length;
      if (placeholders > LIMIT || step.placeholders.some((p: unknown) => !text(p, 128)))
        throw new Error(INVALID_INPUT);
    }
    const used = [...new Set(outline.steps.flatMap((step) => [...step.placeholders]))].sort(
      compare,
    );
    for (const block of outline.examples) {
      if (
        !block ||
        !line(block.line) ||
        !text(block.identity, 256) ||
        (block.name !== undefined && (typeof block.name !== 'string' || block.name.length > 256)) ||
        !Array.isArray(block.headers) ||
        !Array.isArray(block.rows) ||
        (block.references !== undefined && !Array.isArray(block.references))
      )
        throw new Error(INVALID_INPUT);
      examplesCount += 1;
      headersCount += block.headers.length;
      if (examplesCount > LIMIT || headersCount > LIMIT) throw new Error(INVALID_INPUT);
      refsCount += block.references?.length ?? 0;
      rows += block.rows.length;
      if (refsCount > LIMIT || rows > LIMIT) throw new Error(INVALID_INPUT);
      const refs = new Map<string, RequirementTraceReference>();
      for (const ref of [...outlineRefs, ...(block.references ?? [])]) {
        if (!refValid(ref)) throw new Error(INVALID_INPUT);
        refs.set(refKey(ref), { kind: ref.kind, identifier: ref.identifier });
      }
      const headers = new Map<string, number[]>();
      block.headers.forEach((header: unknown, i: number) => {
        if (!text(header, 128)) throw new Error(INVALID_INPUT);
        const indices = headers.get(header) ?? [];
        indices.push(i);
        headers.set(header, indices);
      });
      const bindings = used.map((name) => ({ name, index: headers.get(name) }));
      for (const row of block.rows) {
        if (!row || !line(row.line) || !text(row.identity, 256) || !Array.isArray(row.cells))
          throw new Error(INVALID_INPUT);
        cells += row.cells.length;
        if (
          cells > LIMIT ||
          row.cells.some((cell: unknown) => typeof cell !== 'string' || cell.length > 512)
        )
          throw new Error(INVALID_INPUT);
        const keyBase = JSON.stringify([outline.path, block.identity, row.identity]);
        for (const ref of refs.values()) {
          const key = JSON.stringify([keyBase, refKey(ref)]);
          const list = indexed.get(key) ?? [];
          list.push({
            outline,
            block,
            row,
            refs:
              bindings.every((b) => b.index?.length === 1) &&
              row.cells.length === block.headers.length
                ? [ref]
                : [],
          });
          indexed.set(key, list);
        }
      }
    }
  }
  return indexed;
}

/** Compares only step-consumed placeholders by exact column header; raw cells are never emitted. */
export function detectGherkinExampleValueDrift(input: {
  readonly base: readonly GherkinValueDriftOutline[];
  readonly head: readonly GherkinValueDriftOutline[];
}) {
  if (
    !input ||
    !Array.isArray(input.base) ||
    !Array.isArray(input.head) ||
    input.base.length > LIMIT ||
    input.head.length > LIMIT
  )
    throw new Error(INVALID_INPUT);
  const base = indexRows(input.base),
    head = indexRows(input.head);
  const findings: GherkinExampleValueDriftFinding[] = [];
  const incomplete: {
    path: string;
    outlineLine: number;
    examplesLine: number;
    rowLine: number;
    rowIdentity: string;
    reason: 'missing_binding' | 'ambiguous_identity' | 'invalid_row_shape';
  }[] = [];
  for (const [key, oldMatches] of base) {
    const newMatches = head.get(key);
    if (!newMatches) continue; // Deleted rows remain the coverage check's responsibility.
    const representative = oldMatches[0]!;
    if (oldMatches.length !== 1 || newMatches.length !== 1) {
      incomplete.push({
        path: representative.outline.path,
        outlineLine: representative.outline.line,
        examplesLine: representative.block.line,
        rowLine: representative.row.line,
        rowIdentity: representative.row.identity,
        reason: 'ambiguous_identity',
      });
      continue;
    }
    const old = oldMatches[0]!,
      current = newMatches[0]!;
    const oldUsed = [...new Set(old.outline.steps.flatMap((step) => [...step.placeholders]))].sort(
      compare,
    );
    const newUsed = [
      ...new Set(current.outline.steps.flatMap((step) => [...step.placeholders])),
    ].sort(compare);
    const names = [...new Set([...oldUsed, ...newUsed])].sort(compare);
    const oldHeaders = uniqueHeaderIndices(old.block.headers);
    const newHeaders = uniqueHeaderIndices(current.block.headers);
    const relevant = names.filter((name) => oldUsed.includes(name) || newUsed.includes(name));
    if (
      old.refs.length === 0 ||
      current.refs.length === 0 ||
      relevant.some(
        (name) =>
          oldHeaders.get(name) === undefined ||
          oldHeaders.get(name) === -1 ||
          newHeaders.get(name) === undefined ||
          newHeaders.get(name) === -1,
      ) ||
      old.row.cells.length !== old.block.headers.length ||
      current.row.cells.length !== current.block.headers.length
    ) {
      incomplete.push({
        path: current.outline.path,
        outlineLine: current.outline.line,
        examplesLine: current.block.line,
        rowLine: current.row.line,
        rowIdentity: current.row.identity,
        reason:
          old.refs.length === 0 ||
          current.refs.length === 0 ||
          relevant.some(
            (n) =>
              oldHeaders.get(n) === undefined ||
              oldHeaders.get(n) === -1 ||
              newHeaders.get(n) === undefined ||
              newHeaders.get(n) === -1,
          )
            ? 'missing_binding'
            : 'invalid_row_shape',
      });
      continue;
    }
    const oldRefs = new Set(old.outline.references.concat(old.block.references ?? []).map(refKey));
    const newRefs = new Set(
      current.outline.references.concat(current.block.references ?? []).map(refKey),
    );
    for (const ref of current.refs) {
      if (!oldRefs.has(refKey(ref)) || !newRefs.has(refKey(ref))) continue;
      const changed = relevant.filter(
        (name) =>
          oldUsed.includes(name) &&
          newUsed.includes(name) &&
          old.row.cells[oldHeaders.get(name)!] !== current.row.cells[newHeaders.get(name)!],
      );
      if (changed.length)
        findings.push({
          path: current.outline.path,
          outlineLine: current.outline.line,
          examplesLine: current.block.line,
          rowLine: current.row.line,
          scenario: current.outline.name,
          ...(current.block.name ? { examplesName: current.block.name } : {}),
          rowIdentity: current.row.identity,
          requirement: ref,
          placeholders: changed,
          evidenceLevel: 'model_inferred',
        });
    }
  }
  const order = (
    a: {
      path: string;
      outlineLine: number;
      examplesLine: number;
      rowLine: number;
      rowIdentity: string;
    },
    b: typeof a,
  ) =>
    compare(a.path, b.path) ||
    a.outlineLine - b.outlineLine ||
    a.examplesLine - b.examplesLine ||
    a.rowLine - b.rowLine ||
    compare(a.rowIdentity, b.rowIdentity);
  findings.sort(
    (a, b) =>
      order(a, b) ||
      compare(a.requirement.kind, b.requirement.kind) ||
      compare(a.requirement.identifier, b.requirement.identifier),
  );
  incomplete.sort(order);
  return {
    version: GHERKIN_EXAMPLE_VALUE_DRIFT_VERSION,
    status: incomplete.length
      ? ('incomplete' as const)
      : findings.length
        ? ('findings' as const)
        : ('clean' as const),
    findings,
    incomplete,
  };
}
