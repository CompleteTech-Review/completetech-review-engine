import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';

export const GHERKIN_EXAMPLES_TRACE_REASSIGNMENT_VERSION = '1.0.0';

export const GHERKIN_EXAMPLES_TRACE_REASSIGNMENT_LIMITS = {
  maxScenarios: 1000,
  maxBlocksPerScenario: 500,
  maxRowsPerBlock: 500,
  maxTargets: 1000,
  maxTotalRows: 10000,
  maxTotalReferences: 10000,
  maxOutputReassignments: 1000,
  maxOutputUnassessed: 1000,
} as const;

export interface GherkinExamplesTraceRow {
  readonly id: string;
  readonly line: number;
  readonly values: readonly string[];
}

export interface GherkinExamplesTraceBlock {
  readonly id: string;
  readonly line: number;
  readonly references: readonly RequirementTraceReference[];
  readonly rows: readonly GherkinExamplesTraceRow[];
  readonly rowInventoryComplete?: boolean;
}

export interface GherkinExamplesTraceScenario {
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly RequirementTraceReference[];
  readonly blocks: readonly GherkinExamplesTraceBlock[];
  readonly parseComplete?: boolean;
}

export interface GherkinExamplesTraceRevisionInput {
  readonly scenarios: readonly GherkinExamplesTraceScenario[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly parseComplete?: boolean;
}

export interface GherkinExamplesTraceRequirement {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly source?: string;
}

export type GherkinExamplesTraceUnassessedReason =
  | 'ambiguous_scenario_match'
  | 'ambiguous_row_match'
  | 'incomplete_parse'
  | 'incomplete_inventory'
  | 'partial_row_inventory'
  | 'unresolved_link'
  | 'ambiguous_link';

export interface GherkinExamplesTraceUnassessed {
  readonly scenarioId: string;
  readonly rowId: string;
  readonly stage: 'previous' | 'head';
  readonly reason: GherkinExamplesTraceUnassessedReason;
  readonly kind?: RequirementTraceTargetKind;
  readonly identifier?: string;
}

export interface GherkinExamplesTraceReassignment {
  readonly scenarioId: string;
  readonly rowId: string;
  readonly previousBlockId: string;
  readonly headBlockId: string;
  readonly lostRequirements: readonly GherkinExamplesTraceRequirement[];
  readonly gainedRequirements: readonly GherkinExamplesTraceRequirement[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinExamplesTraceReassignmentResult {
  readonly version: typeof GHERKIN_EXAMPLES_TRACE_REASSIGNMENT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
  readonly assessedRowIds: readonly string[];
  readonly reassignments: readonly GherkinExamplesTraceReassignment[];
  readonly unassessed: readonly GherkinExamplesTraceUnassessed[];
  readonly totalReassignments: number;
  readonly totalUnassessed: number;
  readonly truncated: boolean;
}

interface RowState {
  scenarioId: string;
  rowId: string;
  blockId: string;
  values: readonly string[];
  references: RequirementTraceReference[];
  key: string;
  locationKey: string;
}

interface RevisionState {
  rows: Map<string, RowState>;
  duplicatedRows: Set<string>;
  incompleteRows: Set<string>;
  parseIncompleteRows: Set<string>;
  incompleteInventoryRows: Set<string>;
  resolved: Map<string, Map<string, GherkinExamplesTraceRequirement>>;
  unresolved: Map<string, RequirementTraceReference[]>;
  ambiguous: Map<string, RequirementTraceReference[]>;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const keyFor = (scenarioId: string, rowId: string) => JSON.stringify([scenarioId, rowId]);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);
const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const validPath = (value: unknown): value is string =>
  validText(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

function analyze(input: GherkinExamplesTraceRevisionInput): RevisionState {
  const limits = GHERKIN_EXAMPLES_TRACE_REASSIGNMENT_LIMITS;
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.scenarios) ||
    !Array.isArray(input.authorizedTargets) ||
    input.scenarios.length > limits.maxScenarios ||
    input.authorizedTargets.length > limits.maxTargets ||
    typeof input.inventoryComplete !== 'boolean' ||
    (input.parseComplete !== undefined && typeof input.parseComplete !== 'boolean')
  )
    throw new Error('Invalid gherkin examples trace reassignment input');

  let totalRows = 0;
  let totalReferences = 0;
  const scenarioCounts = new Map<string, number>();
  const locationCounts = new Map<string, number>();
  const rows = new Map<string, RowState>();
  const rowCounts = new Map<string, number>();
  const incompleteRows = new Set<string>();
  const parseIncompleteRows = new Set<string>();
  const incompleteInventoryRows = new Set<string>();
  const resolverScenarios: {
    path: string;
    line: number;
    name: string;
    references: RequirementTraceReference[];
  }[] = [];
  const resolverKeyToRow = new Map<string, string>();

  for (const scenario of input.scenarios) {
    if (
      !scenario ||
      typeof scenario !== 'object' ||
      !validText(scenario.id, 256) ||
      !validPath(scenario.path) ||
      !Number.isSafeInteger(scenario.line) ||
      scenario.line < 1 ||
      !validText(scenario.name, 256) ||
      !Array.isArray(scenario.references) ||
      !Array.isArray(scenario.blocks) ||
      scenario.blocks.length > limits.maxBlocksPerScenario ||
      (scenario.parseComplete !== undefined && typeof scenario.parseComplete !== 'boolean')
    ) {
      throw new Error('Invalid gherkin examples trace reassignment input');
    }
    scenarioCounts.set(scenario.id, (scenarioCounts.get(scenario.id) ?? 0) + 1);
    const locationKey = JSON.stringify([scenario.path, scenario.line, scenario.name]);
    locationCounts.set(locationKey, (locationCounts.get(locationKey) ?? 0) + 1);
    for (const block of scenario.blocks) {
      if (
        !block ||
        typeof block !== 'object' ||
        !validText(block.id, 256) ||
        !Number.isSafeInteger(block.line) ||
        block.line < 1 ||
        !Array.isArray(block.references) ||
        !Array.isArray(block.rows) ||
        block.rows.length > limits.maxRowsPerBlock ||
        (block.rowInventoryComplete !== undefined &&
          typeof block.rowInventoryComplete !== 'boolean')
      ) {
        throw new Error('Invalid gherkin examples trace reassignment input');
      }
      for (const row of block.rows) {
        if (
          !row ||
          typeof row !== 'object' ||
          !validText(row.id, 256) ||
          !Number.isSafeInteger(row.line) ||
          row.line < 1 ||
          !Array.isArray(row.values) ||
          row.values.some((v: unknown) => typeof v !== 'string')
        ) {
          throw new Error('Invalid gherkin examples trace reassignment input');
        }
        totalRows += 1;
        const rowKey = keyFor(scenario.id, row.id);
        rowCounts.set(rowKey, (rowCounts.get(rowKey) ?? 0) + 1);
        const references = [...scenario.references, ...block.references];
        totalReferences += references.length;
        if (totalRows > limits.maxTotalRows || totalReferences > limits.maxTotalReferences) {
          throw new Error('Invalid gherkin examples trace reassignment input');
        }
        const identity = `${scenario.id}\u0000${row.id}`;
        rows.set(rowKey, {
          scenarioId: scenario.id,
          rowId: row.id,
          blockId: block.id,
          values: [...row.values],
          references,
          key: identity,
          locationKey,
        });
        if (block.rowInventoryComplete === false) incompleteRows.add(rowKey);
        if (input.parseComplete === false || scenario.parseComplete === false)
          parseIncompleteRows.add(rowKey);
        if (!input.inventoryComplete && references.length > 0) incompleteInventoryRows.add(rowKey);
        const synthetic = {
          path: scenario.path,
          line: row.line,
          name: `${scenario.name}::${block.id}::${row.id}`,
          references,
        };
        resolverScenarios.push(synthetic);
        resolverKeyToRow.set(
          JSON.stringify([synthetic.path, synthetic.line, synthetic.name]),
          rowKey,
        );
      }
    }
  }
  const duplicatedRows = new Set(
    [...rowCounts].filter(([, count]) => count > 1).map(([key]) => key),
  );
  const duplicateScenarioIds = new Set(
    [...scenarioCounts].filter(([, count]) => count > 1).map(([id]) => id),
  );
  for (const [key, row] of rows)
    if (duplicateScenarioIds.has(row.scenarioId) || locationCounts.get(row.locationKey)! > 1)
      duplicatedRows.add(key);

  let correlation: ReturnType<typeof correlateRequirementTraceLinks>;
  try {
    correlation = correlateRequirementTraceLinks({
      scenarios: resolverScenarios,
      linkedTargets: input.authorizedTargets,
      inventoryComplete: input.inventoryComplete,
    });
  } catch {
    throw new Error('Invalid gherkin examples trace reassignment input');
  }
  const resolved = new Map<string, Map<string, GherkinExamplesTraceRequirement>>();
  const unresolved = new Map<string, RequirementTraceReference[]>();
  const ambiguous = new Map<string, RequirementTraceReference[]>();
  const rowFor = (row: { path: string; line: number; scenario: string }) =>
    resolverKeyToRow.get(JSON.stringify([row.path, row.line, row.scenario]));
  for (const item of correlation.resolved) {
    const rowKey = rowFor(item);
    if (!rowKey) continue;
    const target = input.authorizedTargets.find(
      (entry) => entry.kind === item.kind && entry.identifier === item.identifier,
    );
    if (!target) continue;
    const targets = resolved.get(rowKey) ?? new Map();
    targets.set(refKey(item), {
      kind: item.kind,
      identifier: item.identifier,
      ...(target.source === undefined ? {} : { source: target.source }),
    });
    resolved.set(rowKey, targets);
  }
  for (const item of correlation.missing) {
    const rowKey = rowFor(item);
    if (!rowKey) continue;
    const refs = unresolved.get(rowKey) ?? [];
    refs.push({ kind: item.kind, identifier: item.identifier });
    unresolved.set(rowKey, refs);
  }
  for (const item of correlation.ambiguous) {
    const rowKey = rowFor(item);
    if (!rowKey) continue;
    const refs = ambiguous.get(rowKey) ?? [];
    refs.push({ kind: item.kind, identifier: item.identifier });
    ambiguous.set(rowKey, refs);
  }
  return {
    rows,
    duplicatedRows,
    incompleteRows,
    parseIncompleteRows,
    incompleteInventoryRows,
    resolved,
    unresolved,
    ambiguous,
  };
}

/** Compare effective authorized requirement links for stable Examples row identities. */
export function compareGherkinExamplesTraceReassignment(input: {
  readonly previous: GherkinExamplesTraceRevisionInput;
  readonly head: GherkinExamplesTraceRevisionInput;
}): GherkinExamplesTraceReassignmentResult {
  if (!input || typeof input !== 'object' || !input.previous || !input.head) {
    throw new Error('Invalid gherkin examples trace reassignment input');
  }
  const previous = analyze(input.previous);
  const head = analyze(input.head);
  const unassessed: GherkinExamplesTraceUnassessed[] = [];
  const add = (entry: GherkinExamplesTraceUnassessed) => unassessed.push(entry);
  for (const [stage, state] of [
    ['previous', previous],
    ['head', head],
  ] as const) {
    for (const key of state.duplicatedRows) {
      const row = state.rows.get(key)!;
      add({ scenarioId: row.scenarioId, rowId: row.rowId, stage, reason: 'ambiguous_row_match' });
    }
    for (const key of state.incompleteRows) {
      const row = state.rows.get(key)!;
      add({ scenarioId: row.scenarioId, rowId: row.rowId, stage, reason: 'partial_row_inventory' });
    }
    for (const key of state.parseIncompleteRows) {
      const row = state.rows.get(key)!;
      add({ scenarioId: row.scenarioId, rowId: row.rowId, stage, reason: 'incomplete_parse' });
    }
    for (const key of state.incompleteInventoryRows) {
      const row = state.rows.get(key)!;
      add({ scenarioId: row.scenarioId, rowId: row.rowId, stage, reason: 'incomplete_inventory' });
    }
    for (const [key, refs] of state.unresolved)
      for (const ref of refs) {
        const row = state.rows.get(key)!;
        add({
          scenarioId: row.scenarioId,
          rowId: row.rowId,
          stage,
          reason: 'unresolved_link',
          kind: ref.kind,
          identifier: ref.identifier,
        });
      }
    for (const [key, refs] of state.ambiguous)
      for (const ref of refs) {
        const row = state.rows.get(key)!;
        add({
          scenarioId: row.scenarioId,
          rowId: row.rowId,
          stage,
          reason: 'ambiguous_link',
          kind: ref.kind,
          identifier: ref.identifier,
        });
      }
  }
  const assessedRowIds: string[] = [];
  const reassignments: GherkinExamplesTraceReassignment[] = [];
  let totalReassignments = 0;
  const shared = [...previous.rows.keys()].filter((key) => head.rows.has(key)).sort(compare);
  for (const key of shared) {
    const before = previous.rows.get(key)!;
    const after = head.rows.get(key)!;
    if (
      [previous, head].some(
        (state) =>
          state.duplicatedRows.has(key) ||
          state.incompleteRows.has(key) ||
          state.parseIncompleteRows.has(key) ||
          state.incompleteInventoryRows.has(key) ||
          state.unresolved.has(key) ||
          state.ambiguous.has(key),
      )
    )
      continue;
    if (JSON.stringify(before.values) !== JSON.stringify(after.values)) continue;
    assessedRowIds.push(`${before.scenarioId}:${before.rowId}`);
    const oldTargets = previous.resolved.get(key) ?? new Map();
    const newTargets = head.resolved.get(key) ?? new Map();
    const lostRequirements = [...oldTargets].filter(([k]) => !newTargets.has(k)).map(([, v]) => v);
    const gainedRequirements = [...newTargets]
      .filter(([k]) => !oldTargets.has(k))
      .map(([, v]) => v);
    const sortTargets = (a: GherkinExamplesTraceRequirement, b: GherkinExamplesTraceRequirement) =>
      compare(a.kind, b.kind) ||
      compare(a.identifier, b.identifier) ||
      compare(a.source ?? '', b.source ?? '');
    lostRequirements.sort(sortTargets);
    gainedRequirements.sort(sortTargets);
    if (lostRequirements.length === 0 && gainedRequirements.length === 0) continue;
    totalReassignments += 1;
    if (reassignments.length < GHERKIN_EXAMPLES_TRACE_REASSIGNMENT_LIMITS.maxOutputReassignments) {
      reassignments.push({
        scenarioId: before.scenarioId,
        rowId: before.rowId,
        previousBlockId: before.blockId,
        headBlockId: after.blockId,
        lostRequirements,
        gainedRequirements,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  reassignments.sort((a, b) => compare(a.scenarioId, b.scenarioId) || compare(a.rowId, b.rowId));
  unassessed.sort(
    (a, b) =>
      compare(a.stage, b.stage) ||
      compare(a.scenarioId, b.scenarioId) ||
      compare(a.rowId, b.rowId) ||
      compare(a.reason, b.reason) ||
      compare(a.kind ?? '', b.kind ?? '') ||
      compare(a.identifier ?? '', b.identifier ?? ''),
  );
  const totalUnassessed = unassessed.length;
  const boundedUnassessed = unassessed.slice(
    0,
    GHERKIN_EXAMPLES_TRACE_REASSIGNMENT_LIMITS.maxOutputUnassessed,
  );
  return {
    version: GHERKIN_EXAMPLES_TRACE_REASSIGNMENT_VERSION,
    evidenceLevel: 'model_inferred',
    representsTestExecution: false,
    assessedRowIds: assessedRowIds.sort(compare),
    reassignments,
    unassessed: boundedUnassessed,
    totalReassignments,
    totalUnassessed,
    truncated:
      totalReassignments > reassignments.length || totalUnassessed > boundedUnassessed.length,
  };
}
