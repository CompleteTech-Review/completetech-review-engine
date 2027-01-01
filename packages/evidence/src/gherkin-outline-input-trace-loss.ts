import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingOutline,
} from './gherkin-example-bindings.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline detection of linked Scenario Outline input tuples lost across revisions. */
export const GHERKIN_OUTLINE_INPUT_TRACE_LOSS_VERSION = '1.0.0';

export interface GherkinOutlineInputTraceLossOutline extends GherkinExampleBindingOutline {
  /** Input columns explicitly classified by the caller. */
  readonly inputColumns: readonly string[];
}

export interface GherkinOutlineInputTraceLossLocation {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
}

export interface GherkinOutlineInputTraceLoss {
  readonly path: string;
  readonly outlineLine: number;
  readonly scenario: string;
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly inputColumns: readonly string[];
  /** Number of caller-designated input values; cell values are never emitted. */
  readonly inputValueCount: number;
  readonly previousRows: readonly GherkinOutlineInputTraceLossLocation[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinOutlineInputTraceLossInventory {
  readonly outlines: readonly GherkinOutlineInputTraceLossOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  /** False when parsing, row extraction, or outline matching omitted candidates. */
  readonly expansionComplete: boolean;
}

const LIMIT = 10000;
const INVALID_INPUT = 'Invalid gherkin outline input trace loss input';
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: { readonly kind: string; readonly identifier: string }) =>
  JSON.stringify([ref.kind, ref.identifier]);
const outlineKey = (path: string, name: string) => JSON.stringify([path, name]);
const blockKey = (path: string, line: number, name: string, examplesName?: string) =>
  JSON.stringify([path, line, name, examplesName ?? '']);
const rowKey = (
  path: string,
  outlineLine: number,
  examplesLine: number,
  rowLine: number,
  scenario: string,
  examplesName?: string,
) => JSON.stringify([path, outlineLine, examplesLine, rowLine, scenario, examplesName ?? '']);
const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;

function validateColumns(value: unknown, counter: { total: number }): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(INVALID_INPUT);
  counter.total += value.length;
  if (counter.total > LIMIT) throw new Error(INVALID_INPUT);
  const seen = new Set<string>();
  for (const column of value) {
    if (!validText(column, 128) || seen.has(column)) throw new Error(INVALID_INPUT);
    seen.add(column);
  }
  return [...seen].sort(compare);
}

function compareLocation(
  a: GherkinOutlineInputTraceLossLocation,
  b: GherkinOutlineInputTraceLossLocation,
) {
  return (
    compare(a.path, b.path) ||
    a.outlineLine - b.outlineLine ||
    a.examplesLine - b.examplesLine ||
    a.rowLine - b.rowLine ||
    compare(a.scenario, b.scenario) ||
    compare(a.examplesName ?? '', b.examplesName ?? '')
  );
}

/**
 * Compares input tuple sets for each uniquely authorized requirement and stable
 * outline. The caller supplies input columns; output columns and row ordering
 * do not participate. Confirmation requires complete inventories and link
 * resolution on both sides. Returned evidence is structural and model inferred.
 */
export function analyzeGherkinOutlineInputTraceLoss(input: {
  readonly previous: GherkinOutlineInputTraceLossInventory;
  readonly current: GherkinOutlineInputTraceLossInventory;
}) {
  if (!input?.previous || !input?.current) throw new Error(INVALID_INPUT);
  const before = inventoryRows(input.previous);
  const after = inventoryRows(input.current);
  if (
    !input.previous.inventoryComplete ||
    !input.current.inventoryComplete ||
    !input.previous.expansionComplete ||
    !input.current.expansionComplete ||
    !before.authorized ||
    !after.authorized ||
    before.unsupported ||
    after.unsupported
  ) {
    return {
      version: GHERKIN_OUTLINE_INPUT_TRACE_LOSS_VERSION,
      status: 'inconclusive' as const,
      losses: [],
    };
  }

  const currentTuples = new Set(after.rows.map((row) => row.identity));
  const lost = new Map<
    string,
    {
      path: string;
      outlineLine: number;
      scenario: string;
      kind: RequirementTraceTargetKind;
      identifier: string;
      inputColumns: readonly string[];
      rows: GherkinOutlineInputTraceLossLocation[];
    }
  >();
  for (const row of before.rows) {
    if (currentTuples.has(row.identity)) continue;
    const groupKey = JSON.stringify([row.outline, row.kind, row.identifier, row.tuple]);
    let group = lost.get(groupKey);
    if (!group) {
      group = {
        path: row.path,
        outlineLine: row.outlineLine,
        scenario: row.scenario,
        kind: row.kind,
        identifier: row.identifier,
        inputColumns: row.inputColumns,
        rows: [],
      };
      lost.set(groupKey, group);
    }
    group.rows.push(row.location);
  }
  const losses: GherkinOutlineInputTraceLoss[] = [...lost.values()]
    .map((group) => ({
      path: group.path,
      outlineLine: group.outlineLine,
      scenario: group.scenario,
      kind: group.kind,
      identifier: group.identifier,
      inputColumns: group.inputColumns,
      inputValueCount: group.inputColumns.length,
      previousRows: group.rows.sort(compareLocation),
      evidenceLevel: 'model_inferred' as const,
    }))
    .sort(
      (a, b) =>
        compare(a.path, b.path) ||
        a.outlineLine - b.outlineLine ||
        compare(a.kind, b.kind) ||
        compare(a.identifier, b.identifier) ||
        compare(a.scenario, b.scenario) ||
        compareLocation(a.previousRows[0]!, b.previousRows[0]!),
    );
  if (losses.length > LIMIT) throw new Error(INVALID_INPUT);
  return { version: GHERKIN_OUTLINE_INPUT_TRACE_LOSS_VERSION, status: 'complete' as const, losses };
}

function inventoryRows(inventory: GherkinOutlineInputTraceLossInventory) {
  if (
    !inventory ||
    !Array.isArray(inventory.outlines) ||
    !Array.isArray(inventory.authorizedTargets) ||
    inventory.outlines.length > LIMIT ||
    inventory.authorizedTargets.length > LIMIT ||
    typeof inventory.inventoryComplete !== 'boolean' ||
    typeof inventory.expansionComplete !== 'boolean'
  )
    throw new Error(INVALID_INPUT);

  const counter = { total: 0 };
  const columnsByOutline = new Map<string, readonly string[]>();
  const cellsByRow = new Map<string, readonly string[]>();
  const headerByBlock = new Map<string, Map<string, number>>();
  const projected: GherkinExampleBindingOutline[] = [];
  let rowCount = 0;
  let unsupported = false;
  const targetKeys = new Set(inventory.authorizedTargets.map(refKey));
  for (const outline of inventory.outlines) {
    if (!outline || !Array.isArray(outline.examples)) throw new Error(INVALID_INPUT);
    const columns = validateColumns(outline.inputColumns, counter);
    const key = outlineKey(outline.path, outline.name);
    if (columnsByOutline.has(key)) throw new Error(INVALID_INPUT);
    columnsByOutline.set(key, columns);
    for (const ref of outline.references) if (!targetKeys.has(refKey(ref))) unsupported = true;
    projected.push({
      path: outline.path,
      line: outline.line,
      name: outline.name,
      references: outline.references,
      steps: outline.steps,
      examples: outline.examples,
    });
    for (const block of outline.examples) {
      if (!Array.isArray(block.headers) || !Array.isArray(block.rows))
        throw new Error(INVALID_INPUT);
      for (const ref of block.references ?? [])
        if (!targetKeys.has(refKey(ref))) unsupported = true;
      if (columns.some((column) => !block.headers.includes(column))) unsupported = true;
      const bKey = blockKey(outline.path, outline.line, outline.name, block.name);
      if (headerByBlock.has(bKey)) throw new Error(INVALID_INPUT);
      const index = new Map<string, number>();
      block.headers.forEach((header: string, i: number) => {
        if (!validText(header, 128) || index.has(header)) throw new Error(INVALID_INPUT);
        index.set(header, i);
      });
      headerByBlock.set(bKey, index);
      for (const row of block.rows) {
        rowCount += 1;
        if (rowCount > LIMIT || !row || !Array.isArray(row.cells)) throw new Error(INVALID_INPUT);
        const rKey = rowKey(
          outline.path,
          outline.line,
          block.line,
          row.line,
          outline.name,
          block.name,
        );
        if (cellsByRow.has(rKey)) throw new Error(INVALID_INPUT);
        cellsByRow.set(rKey, row.cells);
      }
    }
  }
  let bindings: ReturnType<typeof analyzeGherkinExampleBindings>;
  try {
    bindings = analyzeGherkinExampleBindings({
      outlines: projected,
      authorizedTargets: inventory.authorizedTargets,
      inventoryComplete: inventory.inventoryComplete,
    });
  } catch {
    throw new Error(INVALID_INPUT);
  }
  const resolved = new Set(
    bindings.coverage.targets.filter((target) => target.status === 'referenced').map(refKey),
  );
  const rows: Array<{
    identity: string;
    outline: string;
    path: string;
    outlineLine: number;
    scenario: string;
    kind: RequirementTraceTargetKind;
    identifier: string;
    tuple: string;
    inputColumns: readonly string[];
    location: GherkinOutlineInputTraceLossLocation;
  }> = [];
  for (const bound of bindings.usableRows) {
    const oKey = outlineKey(bound.path, bound.scenario);
    const columns = columnsByOutline.get(oKey);
    const bKey = blockKey(bound.path, bound.outlineLine, bound.scenario, bound.examplesName);
    const headerIndex = headerByBlock.get(bKey);
    const missing = columns?.some((column) => !headerIndex?.has(column)) ?? true;
    if (missing) {
      unsupported = true;
      continue;
    }
    const cells = cellsByRow.get(
      rowKey(
        bound.path,
        bound.outlineLine,
        bound.examplesLine,
        bound.rowLine,
        bound.scenario,
        bound.examplesName,
      ),
    );
    if (!cells) throw new Error(INVALID_INPUT);
    const tuple = JSON.stringify(columns!.map((column) => cells[headerIndex!.get(column)!]));
    const stable = outlineKey(bound.path, bound.scenario);
    const location: GherkinOutlineInputTraceLossLocation = {
      path: bound.path,
      outlineLine: bound.outlineLine,
      examplesLine: bound.examplesLine,
      rowLine: bound.rowLine,
      scenario: bound.scenario,
      ...(bound.examplesName ? { examplesName: bound.examplesName } : {}),
    };
    for (const ref of bound.references) {
      if (!resolved.has(refKey(ref))) continue;
      rows.push({
        identity: JSON.stringify([stable, ref.kind, ref.identifier, tuple]),
        outline: stable,
        path: bound.path,
        outlineLine: bound.outlineLine,
        scenario: bound.scenario,
        kind: ref.kind,
        identifier: ref.identifier,
        tuple,
        inputColumns: columns!,
        location,
      });
      if (rows.length > LIMIT) throw new Error(INVALID_INPUT);
    }
  }
  return {
    rows,
    authorized:
      bindings.coverage.targets.every(
        (target) => target.status !== 'ambiguous' && target.status !== 'unknown',
      ) &&
      bindings.correlation.missing.length === 0 &&
      bindings.correlation.ambiguous.length === 0 &&
      bindings.coverage.targets.filter((target) => target.status === 'referenced').length ===
        resolved.size,
    unsupported,
  };
}
