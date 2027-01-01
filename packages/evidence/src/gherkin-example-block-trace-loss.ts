import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingOutline,
} from './gherkin-example-bindings.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
} from './requirement-trace-links.js';

export const GHERKIN_EXAMPLE_BLOCK_TRACE_LOSS_VERSION = '1.0.0';

export interface GherkinExampleBlockTraceOutline {
  /** Caller-established identity, stable across edits and ordering changes. */
  readonly key: string;
  readonly outline: GherkinExampleBindingOutline;
  readonly examples: readonly { readonly key: string }[];
}

export interface GherkinExampleBlockTraceInventory {
  readonly outlines: readonly GherkinExampleBlockTraceOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}

export interface GherkinExampleBlockTraceLoss {
  readonly path: string;
  readonly outlineKey: string;
  readonly examplesKey: string;
  readonly requirement: RequirementTraceReference;
  readonly beforeUsableRows: number;
  readonly afterUsableRows: number;
  readonly evidenceLevel: 'model_inferred';
}

const LIMIT = 10_000;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const keyValid = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256;
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);

/** Compares usable requirement-bound rows independently within stable Examples blocks. */
export function detectGherkinExampleBlockTraceLoss(input: {
  readonly previous: GherkinExampleBlockTraceInventory;
  readonly current: GherkinExampleBlockTraceInventory;
}) {
  if (!input?.previous || !input.current)
    throw new Error('Invalid gherkin example block trace loss input');
  const previous = inventory(input.previous);
  const current = inventory(input.current);
  if (
    !input.previous.inventoryComplete ||
    !input.current.inventoryComplete ||
    !previous.complete ||
    !current.complete
  )
    return {
      version: GHERKIN_EXAMPLE_BLOCK_TRACE_LOSS_VERSION,
      status: 'incomplete' as const,
      losses: [],
    };

  const losses: GherkinExampleBlockTraceLoss[] = [];
  for (const [identity, beforeCounts] of previous.counts) {
    const afterCounts = current.counts.get(identity) ?? new Map<string, number>();
    for (const [requirementKey, beforeUsableRows] of beforeCounts) {
      const afterUsableRows = afterCounts.get(requirementKey) ?? 0;
      if (afterUsableRows >= beforeUsableRows) continue;
      const [path, outlineKey, examplesKey] = JSON.parse(identity) as [string, string, string];
      const requirement = previous.references.get(requirementKey);
      if (!requirement) throw new Error('Invalid gherkin example block trace loss input');
      losses.push({
        path,
        outlineKey,
        examplesKey,
        requirement,
        beforeUsableRows,
        afterUsableRows,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  losses.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      compare(a.outlineKey, b.outlineKey) ||
      compare(a.examplesKey, b.examplesKey) ||
      compare(refKey(a.requirement), refKey(b.requirement)),
  );
  return { version: GHERKIN_EXAMPLE_BLOCK_TRACE_LOSS_VERSION, status: 'complete' as const, losses };
}

function inventory(value: GherkinExampleBlockTraceInventory) {
  if (
    !value ||
    !Array.isArray(value.outlines) ||
    !Array.isArray(value.authorizedTargets) ||
    value.outlines.length > LIMIT ||
    typeof value.inventoryComplete !== 'boolean'
  )
    throw new Error('Invalid gherkin example block trace loss input');
  const counts = new Map<string, Map<string, number>>();
  const references = new Map<string, RequirementTraceReference>();
  const outlineKeys = new Set<string>();
  const blockKeys = new Set<string>();
  const coordinates = new Set<string>();
  const outlines: GherkinExampleBindingOutline[] = [];
  let blocks = 0;
  for (const item of value.outlines) {
    if (
      !item ||
      !keyValid(item.key) ||
      !item.outline ||
      !Array.isArray(item.examples) ||
      item.examples.length !== item.outline.examples?.length
    )
      throw new Error('Invalid gherkin example block trace loss input');
    const outlineId = JSON.stringify([item.outline.path, item.key]);
    if (outlineKeys.has(outlineId)) throw new Error('Duplicate gherkin example block identity');
    outlineKeys.add(outlineId);
    const normalizedExamples = [];
    for (let index = 0; index < item.examples.length; index += 1) {
      const block = item.examples[index];
      const binding = item.outline.examples[index];
      if (!block || !keyValid(block.key) || !binding)
        throw new Error('Invalid gherkin example block trace loss input');
      blocks += 1;
      if (blocks > LIMIT) throw new Error('Invalid gherkin example block trace loss input');
      const id = JSON.stringify([item.outline.path, item.key, block.key]);
      const coordinate = JSON.stringify([item.outline.path, item.outline.line, binding.line]);
      if (blockKeys.has(id) || coordinates.has(coordinate))
        return { counts, references, complete: false };
      blockKeys.add(id);
      coordinates.add(coordinate);
      counts.set(id, new Map());
      normalizedExamples.push(binding);
    }
    outlines.push({ ...item.outline, examples: normalizedExamples });
  }
  const analyzed = analyzeGherkinExampleBindings({
    outlines,
    authorizedTargets: value.authorizedTargets,
    inventoryComplete: value.inventoryComplete,
  });
  if (analyzed.correlation.ambiguous.length || analyzed.correlation.missing.length)
    return { counts, references, complete: false };
  const usableRowsByCoordinate = new Map<string, typeof analyzed.usableRows>();
  for (const row of analyzed.usableRows) {
    const coordinate = JSON.stringify([row.path, row.outlineLine, row.examplesLine]);
    const rows = usableRowsByCoordinate.get(coordinate) ?? [];
    rows.push(row);
    usableRowsByCoordinate.set(coordinate, rows);
  }
  for (const item of value.outlines) {
    item.examples.forEach((block: { readonly key: string }, index: number) => {
      const binding = item.outline.examples[index]!;
      const id = JSON.stringify([item.outline.path, item.key, block.key]);
      const coordinate = JSON.stringify([item.outline.path, item.outline.line, binding.line]);
      const rows = usableRowsByCoordinate.get(coordinate) ?? [];
      for (const row of rows)
        for (const reference of row.references) {
          const key = refKey(reference);
          references.set(key, reference);
          const blockCounts = counts.get(id)!;
          blockCounts.set(key, (blockCounts.get(key) ?? 0) + 1);
        }
    });
  }
  return { counts, references, complete: true };
}
