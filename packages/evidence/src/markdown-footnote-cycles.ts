import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
  type MarkdownReferenceUse,
} from './markdown-reference-resolution.js';

/** Compares caller-extracted local footnote cycles across two snapshots. */
export const MARKDOWN_FOOTNOTE_CYCLES_VERSION = '1.0.0';
const LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;
const ID_LIMIT = 256;
const MAX_TRAVERSAL = 1000;

export interface MarkdownFootnoteCycleUse extends MarkdownReferenceUse {
  readonly occurrenceId: string;
  /** Omit for a body reference; set explicitly for a reference inside a definition. */
  readonly owner?: { readonly documentPath: string; readonly label: string };
}
export interface MarkdownFootnoteCycleSnapshot {
  readonly complete: boolean;
  readonly uses: readonly MarkdownFootnoteCycleUse[];
  readonly definitions: readonly MarkdownReferenceDefinition[];
}
export interface MarkdownFootnoteCycleWitnessStep {
  readonly label: string;
  readonly line: number;
}
export interface MarkdownFootnoteCycleDiagnostic {
  readonly code: 'new-reachable-cycle';
  readonly occurrenceId: string;
  readonly documentPath: string;
  readonly line: number;
  readonly witness: readonly MarkdownFootnoteCycleWitnessStep[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}
function path(value: unknown): value is string {
  return (
    text(value, PATH_LIMIT) &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function key(documentPath: string, label: string): string {
  return `${documentPath}\0${label}`;
}
function validate(snapshot: MarkdownFootnoteCycleSnapshot): {
  readonly cyclesByBodyId: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly MarkdownFootnoteCycleWitnessStep[]>
  >;
} {
  if (
    !record(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.uses) ||
    !Array.isArray(snapshot.definitions) ||
    snapshot.uses.length > LIMIT ||
    snapshot.definitions.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const ids = new Set<string>();
  for (const use of snapshot.uses) {
    if (!record(use) || !text(use.occurrenceId, ID_LIMIT) || ids.has(use.occurrenceId))
      throw new Error('invalid normalized input');
    ids.add(use.occurrenceId);
    if (
      use.owner !== undefined &&
      (!record(use.owner) || !path(use.owner.documentPath) || !text(use.owner.label, TEXT_LIMIT))
    )
      throw new Error('invalid normalized input');
  }
  // Keep the established resolver's record and document-scoped matching rules.
  resolveMarkdownReferences({
    complete: snapshot.complete,
    uses: snapshot.uses,
    definitions: snapshot.definitions,
  });
  const definitions = new Map<string, MarkdownReferenceDefinition[]>();
  for (const definition of snapshot.definitions) {
    const k = key(definition.documentPath, definition.label);
    const entries = definitions.get(k) ?? [];
    entries.push(definition);
    definitions.set(k, entries);
  }
  const unique = (documentPath: string, label: string) => {
    const matches = definitions.get(key(documentPath, label));
    return matches?.length === 1 ? matches[0] : undefined;
  };
  const edges = new Map<string, { target: string; use: MarkdownFootnoteCycleUse }[]>();
  const bodies: MarkdownFootnoteCycleUse[] = [];
  for (const use of snapshot.uses) {
    if (!use.owner) {
      bodies.push(use);
      continue;
    }
    const source = unique(use.owner.documentPath, use.owner.label);
    const target = unique(use.documentPath, use.label);
    if (!source || !target) continue;
    const from = key(source.documentPath, source.label);
    const outgoing = edges.get(from) ?? [];
    outgoing.push({ target: key(target.documentPath, target.label), use });
    edges.set(from, outgoing);
  }
  for (const outgoing of edges.values()) {
    outgoing.sort(
      (left, right) =>
        left.use.line - right.use.line ||
        left.use.occurrenceId.localeCompare(right.use.occurrenceId),
    );
  }
  const cyclesByBodyId = new Map<
    string,
    Map<string, readonly MarkdownFootnoteCycleWitnessStep[]>
  >();
  for (const body of bodies) {
    const root = unique(body.documentPath, body.label);
    if (!root) continue;
    const found = new Map<string, readonly MarkdownFootnoteCycleWitnessStep[]>();
    let traversed = 0;
    const visit = (
      node: string,
      stack: string[],
      pathSteps: MarkdownFootnoteCycleWitnessStep[],
    ) => {
      if (++traversed > MAX_TRAVERSAL) return;
      const activeAt = stack.indexOf(node);
      if (activeAt >= 0) {
        const cycleSteps = pathSteps.slice(activeAt);
        const cycleNodes = stack.slice(activeAt);
        const rotations = cycleNodes.map((_, index) =>
          [...cycleNodes.slice(index), ...cycleNodes.slice(0, index)].join('\u0001'),
        );
        const canonical = rotations.sort()[0]!;
        if (!found.has(canonical)) found.set(canonical, cycleSteps);
        return;
      }
      if (stack.length >= MAX_TRAVERSAL) return;
      const nextStack = [...stack, node];
      for (const edge of edges.get(node) ?? []) {
        const target = unique(...(edge.target.split('\0') as [string, string]));
        if (!target) continue;
        visit(edge.target, nextStack, [...pathSteps, { label: target.label, line: edge.use.line }]);
      }
    };
    visit(key(root.documentPath, root.label), [], []);
    if (found.size) cyclesByBodyId.set(body.occurrenceId, found);
  }
  return { cyclesByBodyId };
}

/** Reports newly reachable definite cycles, using only explicitly owned definition references. */
export function compareMarkdownFootnoteCycles(input: {
  readonly base: MarkdownFootnoteCycleSnapshot;
  readonly head: MarkdownFootnoteCycleSnapshot;
}): {
  readonly validatorVersion: typeof MARKDOWN_FOOTNOTE_CYCLES_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly MarkdownFootnoteCycleDiagnostic[];
} {
  if (!record(input)) throw new Error('invalid normalized input');
  const base = validate(input.base);
  const head = validate(input.head);
  if (!input.base.complete || !input.head.complete) {
    return {
      validatorVersion: MARKDOWN_FOOTNOTE_CYCLES_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [],
    };
  }
  const uses = new Map(head.cyclesByBodyId);
  const diagnostics: MarkdownFootnoteCycleDiagnostic[] = [];
  for (const use of input.head.uses) {
    if (use.owner) continue;
    const cycles = uses.get(use.occurrenceId);
    if (!cycles) continue;
    const prior = base.cyclesByBodyId.get(use.occurrenceId);
    for (const [identity, witness] of [...cycles.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (prior?.has(identity)) continue;
      diagnostics.push({
        code: 'new-reachable-cycle',
        occurrenceId: use.occurrenceId,
        documentPath: use.documentPath,
        line: use.line,
        witness,
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      a.documentPath.localeCompare(b.documentPath) ||
      a.line - b.line ||
      a.occurrenceId.localeCompare(b.occurrenceId),
  );
  return {
    validatorVersion: MARKDOWN_FOOTNOTE_CYCLES_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
