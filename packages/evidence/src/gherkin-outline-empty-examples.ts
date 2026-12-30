import { correlateGherkinOutlineTrace } from './gherkin-outline-trace.js';
import type { AuthorizedRequirementTraceTarget } from './requirement-trace-links.js';

/** Offline comparison of linked outlines' effective concrete example inventory. */
export const GHERKIN_OUTLINE_EMPTY_EXAMPLES_VERSION = '1.0.0';

export interface GherkinOutlineEmptyExamplesOutline {
  /** Stable identity resolved by the caller across revisions. */
  readonly key: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly {
    readonly kind: 'issue' | 'project_requirement';
    readonly identifier: string;
  }[];
  readonly examples: readonly {
    readonly line: number;
    readonly name?: string;
    readonly references: readonly {
      readonly kind: 'issue' | 'project_requirement';
      readonly identifier: string;
    }[];
    /** Data rows only. Header rows must not be included. */
    readonly rows: readonly { readonly line: number }[];
  }[];
}

export interface GherkinOutlineEmptyExamplesInventory {
  readonly outlines: readonly GherkinOutlineEmptyExamplesOutline[];
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly parseComplete: boolean;
  readonly expansionComplete: boolean;
}

export interface GherkinOutlineEmptyExamplesFinding {
  readonly outlineKey: string;
  readonly references: readonly {
    readonly kind: 'issue' | 'project_requirement';
    readonly identifier: string;
  }[];
  readonly previousLocation: {
    readonly path: string;
    readonly line: number;
    readonly scenario: string;
  };
  readonly evidenceLevel: 'model_inferred';
}

const LIMIT = 10_000;
const validKey = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Reports only populated-to-empty transitions with complete, uniquely authorized trace data. */
export function detectGherkinOutlineEmptyExamples(input: {
  readonly previous: GherkinOutlineEmptyExamplesInventory;
  readonly current: GherkinOutlineEmptyExamplesInventory;
}) {
  if (!input?.previous || !input.current)
    throw new Error('Invalid gherkin outline empty examples input');

  const previous = projectInventory(input.previous);
  const current = projectInventory(input.current);
  const complete =
    [input.previous, input.current].every(
      (inventory) =>
        inventory.inventoryComplete && inventory.parseComplete && inventory.expansionComplete,
    ) &&
    previous.authorized &&
    current.authorized;
  if (!complete)
    return {
      version: GHERKIN_OUTLINE_EMPTY_EXAMPLES_VERSION,
      status: 'incomplete' as const,
      findings: [],
    };

  const currentByIdentity = new Map(current.outlines.map((outline) => [outline.identity, outline]));
  const findings: GherkinOutlineEmptyExamplesFinding[] = [];
  for (const outline of previous.outlines) {
    const next = currentByIdentity.get(outline.identity);
    if (!next || outline.rowCount === 0 || next.rowCount !== 0 || outline.references.length === 0)
      continue;
    findings.push({
      outlineKey: outline.key,
      references: outline.references,
      previousLocation: { path: outline.path, line: outline.line, scenario: outline.name },
      evidenceLevel: 'model_inferred',
    });
  }
  findings.sort(
    (a, b) =>
      compare(a.previousLocation.path, b.previousLocation.path) ||
      compare(a.outlineKey, b.outlineKey),
  );
  return { version: GHERKIN_OUTLINE_EMPTY_EXAMPLES_VERSION, status: 'complete' as const, findings };
}

function projectInventory(inventory: GherkinOutlineEmptyExamplesInventory) {
  if (
    !inventory ||
    !Array.isArray(inventory.outlines) ||
    !Array.isArray(inventory.linkedTargets) ||
    inventory.outlines.length > LIMIT ||
    typeof inventory.inventoryComplete !== 'boolean' ||
    typeof inventory.parseComplete !== 'boolean' ||
    typeof inventory.expansionComplete !== 'boolean'
  )
    throw new Error('Invalid gherkin outline empty examples input');

  const seen = new Set<string>();
  let blockCount = 0;
  let rowCount = 0;
  const outlines = inventory.outlines.map((outline) => {
    if (!outline || !validKey(outline.key) || !Array.isArray(outline.examples))
      throw new Error('Invalid gherkin outline empty examples input');
    const identity = JSON.stringify([outline.path, outline.key]);
    if (seen.has(identity)) throw new Error('Duplicate gherkin outline identity');
    seen.add(identity);
    let rows = 0;
    for (const block of outline.examples) {
      blockCount += 1;
      if (!block || !Array.isArray(block.rows) || blockCount > LIMIT)
        throw new Error('Invalid gherkin outline empty examples input');
      rows += block.rows.length;
      rowCount += block.rows.length;
      if (rowCount > LIMIT) throw new Error('Invalid gherkin outline empty examples input');
    }
    return { ...outline, identity, rowCount: rows };
  });

  // A private probe row lets the existing trace helper authorize outline-scoped
  // references even when the real outline currently has no concrete data rows.
  const outlineByProbe = new Map<string, (typeof outlines)[number]>();
  const traceOutlines = outlines.map((outline, index) => {
    const probe = `outline-probe-${index}`;
    outlineByProbe.set(probe, outline);
    const references = [
      ...outline.references,
      ...outline.examples.flatMap(
        (block: GherkinOutlineEmptyExamplesOutline['examples'][number]) => block.references,
      ),
    ].filter(
      (reference, referenceIndex, all) =>
        all.findIndex(
          (candidate) =>
            candidate.kind === reference.kind && candidate.identifier === reference.identifier,
        ) === referenceIndex,
    );
    return {
      path: outline.path,
      line: outline.line,
      name: probe,
      references,
      examples: [{ line: outline.line, references: [], rows: [{ line: outline.line }] }],
    };
  });
  const trace = correlateGherkinOutlineTrace({
    outlines: traceOutlines,
    linkedTargets: inventory.linkedTargets,
    inventoryComplete: inventory.inventoryComplete,
  });
  const authorized = trace.ambiguous.length === 0 && trace.missing.length === 0;
  const resolvedByOutline = new Map<string, Set<string>>();
  for (const entry of trace.resolved) {
    const outline = outlineByProbe.get(entry.scenario);
    if (!outline) continue;
    const refs = resolvedByOutline.get(outline.identity) ?? new Set<string>();
    refs.add(JSON.stringify([entry.kind, entry.identifier]));
    resolvedByOutline.set(outline.identity, refs);
  }
  return {
    authorized,
    outlines: outlines.map((outline) => ({
      ...outline,
      references: [
        ...new Set(
          [
            ...outline.references,
            ...outline.examples.flatMap(
              (block: GherkinOutlineEmptyExamplesOutline['examples'][number]) => block.references,
            ),
          ].map((ref) => JSON.stringify(ref)),
        ),
      ]
        .map(
          (ref) => JSON.parse(ref) as { kind: 'issue' | 'project_requirement'; identifier: string },
        )
        .filter((ref) =>
          resolvedByOutline.get(outline.identity)?.has(JSON.stringify([ref.kind, ref.identifier])),
        )
        .sort((a, b) => compare(`${a.kind}:${a.identifier}`, `${b.kind}:${b.identifier}`)),
    })),
  };
}
