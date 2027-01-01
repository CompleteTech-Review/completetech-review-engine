import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
  type MarkdownReferenceUse,
} from './markdown-reference-resolution.js';

/** Compares caller-extracted local footnote definition reachability across two snapshots. */
export const MARKDOWN_FOOTNOTE_DEFINITION_REACH_VERSION = '1.0.0';
const LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;
const ID_LIMIT = 256;
const MAX_TRAVERSAL = 1000;

export interface MarkdownFootnoteReachUse extends MarkdownReferenceUse {
  readonly occurrenceId: string;
  /** Omit for a body reference; set explicitly for a reference inside a definition. */
  readonly owner?: { readonly documentPath: string; readonly label: string };
}

export interface MarkdownFootnoteReachSnapshot {
  readonly complete: boolean;
  readonly uses: readonly MarkdownFootnoteReachUse[];
  readonly definitions: readonly MarkdownReferenceDefinition[];
}

export interface MarkdownFootnoteReachWitnessStep {
  readonly label: string;
  readonly line: number;
}

export type MarkdownFootnoteReachDiagnosticCode =
  'disconnected-cycle-definition' | 'disconnected-referenced-definition';

export interface MarkdownFootnoteReachDiagnostic {
  readonly code: MarkdownFootnoteReachDiagnosticCode;
  readonly documentPath: string;
  readonly label: string;
  readonly line: number;
  readonly incomingCount: number;
  readonly priorRootOccurrenceId: string;
  readonly priorWitness: readonly MarkdownFootnoteReachWitnessStep[];
}

export interface MarkdownFootnoteReachResult {
  readonly validatorVersion: typeof MARKDOWN_FOOTNOTE_DEFINITION_REACH_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly MarkdownFootnoteReachDiagnostic[];
}

interface ReachInfo {
  readonly rootOccurrenceId: string;
  readonly witness: readonly MarkdownFootnoteReachWitnessStep[];
}

interface Edge {
  readonly target: string;
  readonly use: MarkdownFootnoteReachUse;
}

interface SnapshotGraph {
  readonly uniqueDefinitions: ReadonlyMap<string, MarkdownReferenceDefinition>;
  readonly edges: ReadonlyMap<string, readonly Edge[]>;
  readonly incomingCounts: ReadonlyMap<string, number>;
  readonly reachable: ReadonlyMap<string, ReachInfo>;
  readonly traversalExceeded: boolean;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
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

function definitionKey(documentPath: string, label: string): string {
  return `${documentPath}\0${label}`;
}

function buildGraph(snapshot: MarkdownFootnoteReachSnapshot): SnapshotGraph {
  if (
    !record(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.uses) ||
    !Array.isArray(snapshot.definitions) ||
    snapshot.uses.length > LIMIT ||
    snapshot.definitions.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }
  const ids = new Set<string>();
  for (const use of snapshot.uses) {
    if (!record(use) || !text(use.occurrenceId, ID_LIMIT) || ids.has(use.occurrenceId)) {
      throw new Error('invalid normalized input');
    }
    ids.add(use.occurrenceId);
    if (
      use.owner !== undefined &&
      (!record(use.owner) || !path(use.owner.documentPath) || !text(use.owner.label, TEXT_LIMIT))
    ) {
      throw new Error('invalid normalized input');
    }
  }
  // Reuse the established resolver's record validation and document-scoped matching rules.
  resolveMarkdownReferences({
    complete: snapshot.complete,
    uses: snapshot.uses,
    definitions: snapshot.definitions,
  });

  const definitionsByKey = new Map<string, MarkdownReferenceDefinition[]>();
  for (const definition of snapshot.definitions) {
    const k = definitionKey(definition.documentPath, definition.label);
    const matches = definitionsByKey.get(k) ?? [];
    matches.push(definition);
    definitionsByKey.set(k, matches);
  }
  const uniqueDefinitions = new Map<string, MarkdownReferenceDefinition>();
  for (const [k, matches] of definitionsByKey) {
    if (matches.length === 1) uniqueDefinitions.set(k, matches[0]!);
  }

  const edges = new Map<string, Edge[]>();
  const incomingCounts = new Map<string, number>();
  const bodies: MarkdownFootnoteReachUse[] = [];
  for (const use of snapshot.uses) {
    if (!use.owner) {
      bodies.push(use);
      continue;
    }
    const sourceKey = definitionKey(use.owner.documentPath, use.owner.label);
    const targetKey = definitionKey(use.documentPath, use.label);
    if (!uniqueDefinitions.has(sourceKey) || !uniqueDefinitions.has(targetKey)) continue;
    const outgoing = edges.get(sourceKey) ?? [];
    outgoing.push({ target: targetKey, use });
    edges.set(sourceKey, outgoing);
    incomingCounts.set(targetKey, (incomingCounts.get(targetKey) ?? 0) + 1);
  }

  for (const outgoing of edges.values()) {
    outgoing.sort(
      (left, right) =>
        left.use.line - right.use.line ||
        compareText(left.use.occurrenceId, right.use.occurrenceId),
    );
  }
  bodies.sort(
    (left, right) =>
      compareText(left.documentPath, right.documentPath) ||
      left.line - right.line ||
      compareText(left.occurrenceId, right.occurrenceId),
  );

  const reachable = new Map<string, ReachInfo>();
  const queue: Array<{ readonly nodeKey: string; readonly info: ReachInfo }> = [];
  let traversalExceeded = false;
  let visitedCount = 0;

  for (const body of bodies) {
    const rootKey = definitionKey(body.documentPath, body.label);
    const rootDef = uniqueDefinitions.get(rootKey);
    if (!rootDef || reachable.has(rootKey)) continue;
    if (++visitedCount > MAX_TRAVERSAL) {
      traversalExceeded = true;
      break;
    }
    const info: ReachInfo = {
      rootOccurrenceId: body.occurrenceId,
      witness: [{ label: rootDef.label, line: body.line }],
    };
    reachable.set(rootKey, info);
    queue.push({ nodeKey: rootKey, info });
  }

  let cursor = 0;
  while (!traversalExceeded && cursor < queue.length) {
    const current = queue[cursor++]!;
    for (const edge of edges.get(current.nodeKey) ?? []) {
      if (reachable.has(edge.target)) continue;
      const targetDef = uniqueDefinitions.get(edge.target);
      if (!targetDef) continue;
      if (++visitedCount > MAX_TRAVERSAL) {
        traversalExceeded = true;
        break;
      }
      const info: ReachInfo = {
        rootOccurrenceId: current.info.rootOccurrenceId,
        witness: [...current.info.witness, { label: targetDef.label, line: edge.use.line }],
      };
      reachable.set(edge.target, info);
      queue.push({ nodeKey: edge.target, info });
    }
  }

  return { uniqueDefinitions, edges, incomingCounts, reachable, traversalExceeded };
}

function canReachSelf(startKey: string, edges: ReadonlyMap<string, readonly Edge[]>): boolean {
  const seen = new Set<string>();
  const stack: string[] = [];
  let steps = 0;
  for (const edge of edges.get(startKey) ?? []) {
    if (edge.target === startKey) return true;
    if (!seen.has(edge.target)) {
      seen.add(edge.target);
      stack.push(edge.target);
    }
  }
  while (stack.length > 0) {
    if (++steps > MAX_TRAVERSAL) return false;
    const current = stack.pop()!;
    for (const edge of edges.get(current) ?? []) {
      if (edge.target === startKey) return true;
      if (!seen.has(edge.target)) {
        seen.add(edge.target);
        stack.push(edge.target);
      }
    }
  }
  return false;
}

/**
 * Reports retained footnote definitions that were reachable from a body reference
 * in base, become unreachable in head, and still retain at least one incoming
 * definition reference in head.
 */
export function compareMarkdownFootnoteDefinitionReach(input: {
  readonly base: MarkdownFootnoteReachSnapshot;
  readonly head: MarkdownFootnoteReachSnapshot;
}): MarkdownFootnoteReachResult {
  if (!record(input)) throw new Error('invalid normalized input');
  const base = buildGraph(input.base);
  const head = buildGraph(input.head);
  if (
    !input.base.complete ||
    !input.head.complete ||
    base.traversalExceeded ||
    head.traversalExceeded
  ) {
    return {
      validatorVersion: MARKDOWN_FOOTNOTE_DEFINITION_REACH_VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [],
    };
  }

  const diagnostics: MarkdownFootnoteReachDiagnostic[] = [];
  for (const [defKey, prior] of base.reachable) {
    const headDef = head.uniqueDefinitions.get(defKey);
    if (!headDef || head.reachable.has(defKey)) continue;
    const incomingCount = head.incomingCounts.get(defKey) ?? 0;
    if (incomingCount === 0) continue;
    const code: MarkdownFootnoteReachDiagnosticCode = canReachSelf(defKey, head.edges)
      ? 'disconnected-cycle-definition'
      : 'disconnected-referenced-definition';
    diagnostics.push({
      code,
      documentPath: headDef.documentPath,
      label: headDef.label,
      line: headDef.line,
      incomingCount,
      priorRootOccurrenceId: prior.rootOccurrenceId,
      priorWitness: prior.witness,
    });
  }

  diagnostics.sort(
    (left, right) =>
      compareText(left.documentPath, right.documentPath) ||
      left.line - right.line ||
      compareText(left.label, right.label) ||
      compareText(left.code, right.code),
  );

  return {
    validatorVersion: MARKDOWN_FOOTNOTE_DEFINITION_REACH_VERSION,
    evidenceLevel: 'static_tool',
    status: 'compared',
    diagnostics,
  };
}
