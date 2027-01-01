import type {
  MarkdownFootnoteCycleSnapshot,
  MarkdownFootnoteCycleUse,
} from './markdown-footnote-cycles.js';
import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
  type MarkdownReferenceDiagnosticCode,
} from './markdown-reference-resolution.js';

/** Traces newly unresolved nested local footnote references back to visible body references. */
export const MARKDOWN_FOOTNOTE_BROKEN_CHAIN_VERSION = '1.0.0';
const LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;
const ID_LIMIT = 256;
const DEFAULT_MAX_TRAVERSAL = 1000;
const MAX_TRAVERSAL_LIMIT = 10_000;

export interface MarkdownFootnoteBrokenChainWitnessStep {
  readonly occurrenceId: string;
  readonly documentPath: string;
  readonly label: string;
  readonly line: number;
}

export interface MarkdownFootnoteBrokenChainDiagnostic {
  readonly code: 'new-reachable-broken-reference';
  readonly resolution: MarkdownReferenceDiagnosticCode;
  readonly rootOccurrenceId: string;
  readonly endpointOccurrenceId: string;
  readonly documentPath: string;
  readonly rootLine: number;
  readonly endpointLabel: string;
  readonly endpointLine: number;
  readonly witness: readonly MarkdownFootnoteBrokenChainWitnessStep[];
}

export type MarkdownFootnoteBrokenChainUncertaintyReason =
  'ambiguous-owner' | 'ambiguous-root' | 'incomplete-inventory' | 'traversal-limit';

export interface MarkdownFootnoteBrokenChainUncertainty {
  readonly reason: MarkdownFootnoteBrokenChainUncertaintyReason;
  readonly documentPath?: string;
  readonly occurrenceId?: string;
  readonly line?: number;
  readonly detail: string;
}

export interface MarkdownFootnoteBrokenChainResult {
  readonly validatorVersion: typeof MARKDOWN_FOOTNOTE_BROKEN_CHAIN_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly MarkdownFootnoteBrokenChainDiagnostic[];
  readonly uncertainties: readonly MarkdownFootnoteBrokenChainUncertainty[];
}

interface ReachableBrokenEndpoint {
  readonly resolution: MarkdownReferenceDiagnosticCode;
  readonly use: MarkdownFootnoteCycleUse;
  readonly witness: readonly MarkdownFootnoteBrokenChainWitnessStep[];
}

interface AnalyzedSnapshot {
  readonly rootsById: ReadonlyMap<string, MarkdownFootnoteCycleUse>;
  readonly brokenByRootId: ReadonlyMap<string, ReadonlyMap<string, ReachableBrokenEndpoint>>;
  readonly truncatedRootIds: ReadonlySet<string>;
  readonly uncertainties: readonly MarkdownFootnoteBrokenChainUncertainty[];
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

function compareUses(left: MarkdownFootnoteCycleUse, right: MarkdownFootnoteCycleUse): number {
  return (
    left.line - right.line ||
    left.occurrenceId.localeCompare(right.occurrenceId) ||
    left.documentPath.localeCompare(right.documentPath) ||
    left.label.localeCompare(right.label)
  );
}

function analyzeSnapshot(
  side: 'base' | 'head',
  snapshot: MarkdownFootnoteCycleSnapshot,
  maxTraversal: number,
): AnalyzedSnapshot {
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

  // Reuse the established resolver for record validation and document-local matching rules.
  const resolution = resolveMarkdownReferences({
    complete: snapshot.complete,
    uses: snapshot.uses,
    definitions: snapshot.definitions,
  });

  const definitionsByKey = new Map<string, MarkdownReferenceDefinition[]>();
  for (const definition of snapshot.definitions) {
    const defKey = key(definition.documentPath, definition.label);
    const list = definitionsByKey.get(defKey) ?? [];
    list.push(definition);
    definitionsByKey.set(defKey, list);
  }

  const resolutionFor = (
    documentPath: string,
    label: string,
  ): MarkdownReferenceDiagnosticCode | undefined => {
    const count = definitionsByKey.get(key(documentPath, label))?.length ?? 0;
    if (count > 1) return 'ambiguous-definition';
    if (count === 0) return snapshot.complete ? 'missing-definition' : 'incomplete-inventory';
    return undefined;
  };

  let expectedDiagnostics = 0;
  for (const use of snapshot.uses) {
    if (resolutionFor(use.documentPath, use.label) !== undefined) expectedDiagnostics += 1;
  }
  if (expectedDiagnostics !== resolution.diagnostics.length) {
    throw new Error('invalid normalized input');
  }

  const uncertainties: MarkdownFootnoteBrokenChainUncertainty[] = [];
  if (!snapshot.complete) {
    uncertainties.push({
      reason: 'incomplete-inventory',
      detail: `${side} snapshot inventory is incomplete`,
    });
  }

  const edges = new Map<string, MarkdownFootnoteCycleUse[]>();
  const roots: MarkdownFootnoteCycleUse[] = [];
  const rootsById = new Map<string, MarkdownFootnoteCycleUse>();

  for (const use of snapshot.uses) {
    if (!use.owner) {
      roots.push(use);
      rootsById.set(use.occurrenceId, use);
      continue;
    }
    const ownerCount =
      definitionsByKey.get(key(use.owner.documentPath, use.owner.label))?.length ?? 0;
    if (ownerCount !== 1) {
      uncertainties.push({
        reason: 'ambiguous-owner',
        documentPath: use.documentPath,
        occurrenceId: use.occurrenceId,
        line: use.line,
        detail: `${side} reference owner ${use.owner.documentPath}#${use.owner.label} matched ${ownerCount} definitions`,
      });
      continue;
    }
    const ownerKey = key(use.owner.documentPath, use.owner.label);
    const outgoing = edges.get(ownerKey) ?? [];
    outgoing.push(use);
    edges.set(ownerKey, outgoing);
  }

  for (const outgoing of edges.values()) {
    outgoing.sort(compareUses);
  }
  roots.sort(
    (left, right) =>
      left.documentPath.localeCompare(right.documentPath) ||
      left.line - right.line ||
      left.occurrenceId.localeCompare(right.occurrenceId),
  );

  const brokenByRootId = new Map<string, Map<string, ReachableBrokenEndpoint>>();
  const truncatedRootIds = new Set<string>();

  for (const root of roots) {
    const rootStatus = resolutionFor(root.documentPath, root.label);
    if (rootStatus === 'ambiguous-definition') {
      uncertainties.push({
        reason: 'ambiguous-root',
        documentPath: root.documentPath,
        occurrenceId: root.occurrenceId,
        line: root.line,
        detail: `${side} body reference ${root.documentPath}#${root.label} matched multiple definitions`,
      });
      continue;
    }
    if (rootStatus !== undefined) continue;

    // BFS over unique definitions avoids enumerating all paths through shared nodes or cycles.
    const rootKey = key(root.documentPath, root.label);
    const visitedDefs = new Set<string>([rootKey]);
    const queue: { defKey: string; steps: readonly MarkdownFootnoteBrokenChainWitnessStep[] }[] = [
      {
        defKey: rootKey,
        steps: [
          {
            occurrenceId: root.occurrenceId,
            documentPath: root.documentPath,
            label: root.label,
            line: root.line,
          },
        ],
      },
    ];
    const broken = new Map<string, ReachableBrokenEndpoint>();
    let traversed = 0;
    let queueIndex = 0;

    while (queueIndex < queue.length) {
      const current = queue[queueIndex++]!;
      const outgoing = edges.get(current.defKey);
      if (!outgoing) continue;

      for (const edge of outgoing) {
        if (++traversed > maxTraversal) {
          truncatedRootIds.add(root.occurrenceId);
          uncertainties.push({
            reason: 'traversal-limit',
            documentPath: root.documentPath,
            occurrenceId: root.occurrenceId,
            line: root.line,
            detail: `${side} traversal reached limit of ${maxTraversal} edges`,
          });
          queueIndex = queue.length;
          break;
        }

        const step: MarkdownFootnoteBrokenChainWitnessStep = {
          occurrenceId: edge.occurrenceId,
          documentPath: edge.documentPath,
          label: edge.label,
          line: edge.line,
        };
        const targetStatus = resolutionFor(edge.documentPath, edge.label);
        if (targetStatus !== undefined) {
          if (!broken.has(edge.occurrenceId)) {
            broken.set(edge.occurrenceId, {
              resolution: targetStatus,
              use: edge,
              witness: [...current.steps, step],
            });
          }
          continue;
        }

        const targetKey = key(edge.documentPath, edge.label);
        if (!visitedDefs.has(targetKey)) {
          visitedDefs.add(targetKey);
          queue.push({ defKey: targetKey, steps: [...current.steps, step] });
        }
      }
    }

    if (broken.size > 0) brokenByRootId.set(root.occurrenceId, broken);
  }

  return { rootsById, brokenByRootId, truncatedRootIds, uncertainties };
}

/** Reports newly reachable unresolved nested references with one shortest witness per root and endpoint. */
export function compareMarkdownFootnoteBrokenChains(input: {
  readonly base: MarkdownFootnoteCycleSnapshot;
  readonly head: MarkdownFootnoteCycleSnapshot;
  readonly maxTraversal?: number;
}): MarkdownFootnoteBrokenChainResult {
  if (!record(input)) throw new Error('invalid normalized input');
  const maxTraversal = input.maxTraversal ?? DEFAULT_MAX_TRAVERSAL;
  if (
    !Number.isSafeInteger(maxTraversal) ||
    maxTraversal < 1 ||
    maxTraversal > MAX_TRAVERSAL_LIMIT
  ) {
    throw new Error('invalid normalized input');
  }

  const base = analyzeSnapshot('base', input.base, maxTraversal);
  const head = analyzeSnapshot('head', input.head, maxTraversal);
  const uncertainties = [...base.uncertainties, ...head.uncertainties].sort(
    (left, right) =>
      left.reason.localeCompare(right.reason) ||
      (left.documentPath ?? '').localeCompare(right.documentPath ?? '') ||
      (left.line ?? 0) - (right.line ?? 0) ||
      (left.occurrenceId ?? '').localeCompare(right.occurrenceId ?? '') ||
      left.detail.localeCompare(right.detail),
  );

  if (!input.base.complete || !input.head.complete) {
    return {
      validatorVersion: MARKDOWN_FOOTNOTE_BROKEN_CHAIN_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [],
      uncertainties,
    };
  }

  const diagnostics: MarkdownFootnoteBrokenChainDiagnostic[] = [];
  for (const [rootOccurrenceId, headBroken] of head.brokenByRootId) {
    const root = head.rootsById.get(rootOccurrenceId);
    if (!root) continue;
    if (base.truncatedRootIds.has(rootOccurrenceId)) continue;
    const baseBroken = base.brokenByRootId.get(rootOccurrenceId);

    for (const [endpointOccurrenceId, entry] of headBroken) {
      if (baseBroken?.has(endpointOccurrenceId)) continue;
      diagnostics.push({
        code: 'new-reachable-broken-reference',
        resolution: entry.resolution,
        rootOccurrenceId,
        endpointOccurrenceId,
        documentPath: root.documentPath,
        rootLine: root.line,
        endpointLabel: entry.use.label,
        endpointLine: entry.use.line,
        witness: entry.witness,
      });
    }
  }

  diagnostics.sort(
    (left, right) =>
      left.documentPath.localeCompare(right.documentPath) ||
      left.rootLine - right.rootLine ||
      left.rootOccurrenceId.localeCompare(right.rootOccurrenceId) ||
      left.endpointLine - right.endpointLine ||
      left.endpointOccurrenceId.localeCompare(right.endpointOccurrenceId),
  );

  return {
    validatorVersion: MARKDOWN_FOOTNOTE_BROKEN_CHAIN_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
    uncertainties,
  };
}
