import {
  correlateGherkinOutlineTrace,
  type GherkinScenarioOutline,
} from './gherkin-outline-trace.js';
import type { AuthorizedRequirementTraceTarget } from './requirement-trace-links.js';

/** Offline comparison of caller-expanded, authorized Gherkin example rows. */
export const SCENARIO_EXAMPLE_ROW_LOSS_VERSION = '1.0.0';

export interface ScenarioExampleOutline extends GherkinScenarioOutline {
  /** Stable identity supplied by the parser/caller across source edits. */
  readonly key: string;
  readonly examples: readonly ScenarioExampleBlock[];
}

export interface ScenarioExampleBlock {
  /** Stable identity within its outline; keeps separate Examples blocks distinct. */
  readonly key: string;
  readonly line: number;
  readonly name?: string;
  readonly references: GherkinScenarioOutline['references'];
  readonly rows: readonly ScenarioExampleRow[];
}

export interface ScenarioExampleRow {
  /** Caller-normalized, stable example identity within its Examples block. */
  readonly key: string;
  readonly line: number;
}

export interface ScenarioExampleInventory {
  readonly outlines: readonly ScenarioExampleOutline[];
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  /** False when parsing or expansion omitted any candidate row. */
  readonly expansionComplete: boolean;
}

export interface ScenarioExampleRowLossLocation {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
}

export interface ScenarioExampleRowLoss {
  readonly outlineKey: string;
  readonly examplesKey: string;
  readonly exampleKey: string;
  readonly references: readonly { kind: string; identifier: string }[];
  readonly previousLocation: ScenarioExampleRowLossLocation;
  readonly evidenceLevel: 'model_inferred';
}

const LIMIT = 10_000;
const validKey = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const pairIdentity = (rowIdentity: string, ref: { kind: string; identifier: string }) =>
  JSON.stringify([rowIdentity, ref.kind, ref.identifier]);

/**
 * Compares complete, caller-expanded inventories. It only confirms losses when
 * both inventories and their authorized target correlations are complete.
 */
export function detectScenarioExampleRowLoss(input: {
  readonly previous: ScenarioExampleInventory;
  readonly current: ScenarioExampleInventory;
}) {
  if (!input || !input.previous || !input.current)
    throw new Error('Invalid scenario example row loss input');

  const previous = inventoryRows(input.previous);
  const current = inventoryRows(input.current);
  const complete =
    input.previous.inventoryComplete &&
    input.current.inventoryComplete &&
    input.previous.expansionComplete &&
    input.current.expansionComplete &&
    previous.authorized &&
    current.authorized;
  if (!complete)
    return {
      version: SCENARIO_EXAMPLE_ROW_LOSS_VERSION,
      status: 'incomplete' as const,
      losses: [],
    };

  const currentKeys = new Set(
    current.rows.flatMap((row) => row.references.map((ref) => pairIdentity(row.identity, ref))),
  );
  const losses = previous.rows
    .map((row) => ({
      ...row,
      lostReferences: row.references.filter(
        (ref) => !currentKeys.has(pairIdentity(row.identity, ref)),
      ),
    }))
    .filter((row) => row.lostReferences.length > 0)
    .map((row): ScenarioExampleRowLoss => ({
      outlineKey: row.outlineKey,
      examplesKey: row.examplesKey,
      exampleKey: row.exampleKey,
      references: row.lostReferences,
      previousLocation: row.location,
      evidenceLevel: 'model_inferred',
    }))
    .sort(
      (a, b) =>
        compare(a.previousLocation.path, b.previousLocation.path) ||
        compare(a.outlineKey, b.outlineKey) ||
        compare(a.examplesKey, b.examplesKey) ||
        compare(a.exampleKey, b.exampleKey),
    );
  return { version: SCENARIO_EXAMPLE_ROW_LOSS_VERSION, status: 'complete' as const, losses };
}

function inventoryRows(inventory: ScenarioExampleInventory) {
  if (
    !inventory ||
    !Array.isArray(inventory.outlines) ||
    !Array.isArray(inventory.linkedTargets) ||
    inventory.outlines.length > LIMIT ||
    typeof inventory.inventoryComplete !== 'boolean' ||
    typeof inventory.expansionComplete !== 'boolean'
  )
    throw new Error('Invalid scenario example row loss input');

  const outlines: GherkinScenarioOutline[] = [];
  const keySet = new Set<string>();
  let blockCount = 0;
  let rowCount = 0;
  for (const outline of inventory.outlines) {
    if (!outline || !validKey(outline.key) || !Array.isArray(outline.examples))
      throw new Error('Invalid scenario example row loss input');
    const outlineIdentity = JSON.stringify([outline.path, outline.key]);
    if (keySet.has(`o:${outlineIdentity}`)) throw new Error('Duplicate scenario example identity');
    keySet.add(`o:${outlineIdentity}`);
    const examples = outline.examples.map((block: ScenarioExampleBlock) => {
      if (!block || !validKey(block.key) || !Array.isArray(block.rows))
        throw new Error('Invalid scenario example row loss input');
      blockCount += 1;
      if (blockCount > LIMIT) throw new Error('Invalid scenario example row loss input');
      const blockIdentity = JSON.stringify([outlineIdentity, block.key]);
      if (keySet.has(`b:${blockIdentity}`)) throw new Error('Duplicate scenario example identity');
      keySet.add(`b:${blockIdentity}`);
      const rowKeys = new Set<string>();
      for (const row of block.rows) {
        if (!row || !validKey(row.key)) throw new Error('Invalid scenario example row loss input');
        rowCount += 1;
        if (rowCount > LIMIT || rowKeys.has(row.key))
          throw new Error('Duplicate or excessive scenario example identity');
        rowKeys.add(row.key);
        keySet.add(`r:${JSON.stringify([blockIdentity, row.key])}`);
      }
      return {
        ...block,
        rows: block.rows.map((row: ScenarioExampleRow) => ({ line: row.line })),
      };
    });
    outlines.push({ ...outline, examples });
  }

  const trace = correlateGherkinOutlineTrace({
    outlines,
    linkedTargets: inventory.linkedTargets,
    inventoryComplete: inventory.inventoryComplete,
  });
  const authorized = trace.ambiguous.length === 0 && trace.missing.length === 0;
  let everyRowBound = true;
  const rows = inventory.outlines.flatMap((outline: ScenarioExampleOutline) =>
    outline.examples.flatMap((block: ScenarioExampleBlock) =>
      block.rows.map((row: ScenarioExampleRow) => {
        const location: ScenarioExampleRowLossLocation = {
          path: outline.path,
          outlineLine: outline.line,
          examplesLine: block.line,
          rowLine: row.line,
          scenario: outline.name,
          ...(block.name ? { examplesName: block.name } : {}),
        };
        const references = [...outline.references, ...block.references]
          .filter(
            (ref, index, all) =>
              all.findIndex(
                (candidate) =>
                  candidate.kind === ref.kind && candidate.identifier === ref.identifier,
              ) === index,
          )
          .sort((a, b) => compare(`${a.kind}:${a.identifier}`, `${b.kind}:${b.identifier}`));
        if (references.length === 0) everyRowBound = false;
        return {
          identity: JSON.stringify([outline.path, outline.key, block.key, row.key]),
          outlineKey: outline.key,
          examplesKey: block.key,
          exampleKey: row.key,
          references,
          location,
        };
      }),
    ),
  );
  return { rows, authorized: authorized && everyRowBound };
}
