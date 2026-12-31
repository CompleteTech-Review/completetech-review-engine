import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import type {
  AriaExecutionProvenance,
  AriaLocation,
  AriaObservation,
  AriaRuleMapping,
} from './aria-rule-evidence.js';
import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';

/** Bounded offline detection of explicit aria-description shadowed by aria-describedby. */
export const ARIA_DESCRIPTION_PRECEDENCE_VERSION = '1.0.0';
export const ARIA_DESCRIPTION_PRECEDENCE_RULE = 'aria/description-precedence';
export const ARIA_DESCRIPTION_MAX_DOCUMENTS = 200;
export const ARIA_DESCRIPTION_MAX_NODES = 20_000;
export const ARIA_DESCRIPTION_MAX_TOKENS = 20_000;
const MAX_AGGREGATE_CHARACTERS = 1_000_000;

export interface AriaDescriptionEvidence {
  readonly nonempty: boolean;
  readonly dynamic?: boolean;
}

export type AriaDescriptionComparison = 'different' | 'equivalent' | 'empty' | 'unknown';

export interface AriaDescriptionNode {
  readonly elementId: string;
  readonly treeScope: string;
  readonly location: AriaLocation;
  readonly id?: string;
  readonly ariaDescription?: AriaDescriptionEvidence;
  readonly ariaDescribedby?: string;
  readonly ariaDescribedbyComparison?: AriaDescriptionComparison;
}

export interface AriaDescriptionDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaDescriptionNode[];
}

export interface AriaDescriptionSnapshot {
  readonly documents: readonly AriaDescriptionDocument[];
}

export interface AriaDescriptionPrecedenceInput {
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly before: AriaDescriptionSnapshot;
  readonly after: AriaDescriptionSnapshot;
  readonly changedFiles: readonly ChangedFile[];
}

export type AriaDescriptionReferenceStatus =
  'resolved' | 'missing' | 'duplicate' | 'unknown' | 'partial' | 'none';

export type AriaDescriptionPrecedenceStatus =
  'shadowed' | 'removed' | 'equivalent' | 'empty' | 'unchanged' | 'uncertain';

export type AriaDescriptionPrecedenceReason =
  | 'description_removed'
  | 'replacement_equivalent'
  | 'original_empty'
  | 'replacement_empty'
  | 'outside_changed_lines'
  | 'already_shadowed'
  | 'unresolved_reference'
  | 'duplicate_reference'
  | 'partial_reference'
  | 'dynamic_document'
  | 'incomplete_document'
  | 'dynamic_description'
  | 'missing_comparison_evidence';

export interface AriaDescriptionPrecedenceResult {
  readonly document: string;
  readonly treeScope: string;
  readonly elementId: string;
  readonly location: AriaLocation;
  readonly status: AriaDescriptionPrecedenceStatus;
  readonly referenceStatus: AriaDescriptionReferenceStatus;
  readonly tokenCount: number;
  readonly resolvedTokenCount: number;
  readonly reason?: AriaDescriptionPrecedenceReason;
}

interface IndexedNode {
  readonly documentId: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly node: AriaDescriptionNode;
  readonly location: AriaLocation;
}

interface IndexedSnapshot {
  readonly nodesByPairKey: Map<string, IndexedNode>;
  readonly idsByDocument: Map<string, Map<string, Map<string, number>>>;
}

interface TokenResolution {
  readonly status: AriaDescriptionReferenceStatus;
  readonly tokenCount: number;
  readonly resolvedTokenCount: number;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function hasNonWhitespaceControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 12 && code !== 13) || code === 127)
      return true;
  }
  return false;
}

function validLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !hasControlCharacter(value)
  );
}

function validReference(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 100_000 && !hasNonWhitespaceControlCharacter(value)
  );
}

function validDescriptionEvidence(value: unknown): value is AriaDescriptionEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as AriaDescriptionEvidence;
  return (
    typeof candidate.nonempty === 'boolean' &&
    (candidate.dynamic === undefined || typeof candidate.dynamic === 'boolean')
  );
}

function validComparison(value: unknown): value is AriaDescriptionComparison {
  return (
    value === 'different' || value === 'equivalent' || value === 'empty' || value === 'unknown'
  );
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function normalizeLocation(value: unknown): AriaLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid normalized input');
  const candidate = value as AriaLocation;
  if (
    typeof candidate.path !== 'string' ||
    candidate.path.length > 512 ||
    !positive(candidate.line) ||
    (candidate.column !== undefined && !positive(candidate.column)) ||
    (candidate.endLine !== undefined &&
      (!positive(candidate.endLine) || candidate.endLine < candidate.line)) ||
    (candidate.endColumn !== undefined &&
      (!positive(candidate.endColumn) ||
        candidate.endLine === undefined ||
        (candidate.endLine === candidate.line &&
          candidate.column !== undefined &&
          candidate.endColumn < candidate.column)))
  )
    throw new Error('invalid normalized input');

  const path = repositoryRelativePath(candidate.path, 'invalid_input');
  return {
    path,
    line: candidate.line,
    ...(candidate.column === undefined ? {} : { column: candidate.column }),
    ...(candidate.endLine === undefined ? {} : { endLine: candidate.endLine }),
    ...(candidate.endColumn === undefined ? {} : { endColumn: candidate.endColumn }),
  };
}

function pairKey(documentId: string, treeScope: string, elementId: string): string {
  return JSON.stringify([documentId, treeScope, elementId]);
}

function indexSnapshot(
  snapshot: AriaDescriptionSnapshot,
  counters: { nodes: number; characters: number },
): IndexedSnapshot {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !Array.isArray(snapshot.documents) ||
    snapshot.documents.length > ARIA_DESCRIPTION_MAX_DOCUMENTS
  )
    throw new Error('invalid normalized input');

  const documentIds = new Set<string>();
  const nodesByPairKey = new Map<string, IndexedNode>();
  const idsByDocument = new Map<string, Map<string, Map<string, number>>>();

  for (const document of snapshot.documents) {
    if (
      !document ||
      typeof document !== 'object' ||
      Array.isArray(document) ||
      !validLabel(document.id) ||
      typeof document.complete !== 'boolean' ||
      typeof document.dynamicContent !== 'boolean' ||
      !Array.isArray(document.nodes) ||
      documentIds.has(document.id)
    )
      throw new Error('invalid normalized input');

    documentIds.add(document.id);
    counters.nodes += document.nodes.length;
    if (counters.nodes > ARIA_DESCRIPTION_MAX_NODES) throw new Error('invalid normalized input');

    const idsByScope = new Map<string, Map<string, number>>();
    idsByDocument.set(document.id, idsByScope);

    for (const node of document.nodes) {
      if (
        !node ||
        typeof node !== 'object' ||
        Array.isArray(node) ||
        !validLabel(node.elementId) ||
        !validLabel(node.treeScope) ||
        (node.id !== undefined && !validLabel(node.id)) ||
        (node.ariaDescription !== undefined && !validDescriptionEvidence(node.ariaDescription)) ||
        (node.ariaDescribedby !== undefined && !validReference(node.ariaDescribedby)) ||
        (node.ariaDescribedbyComparison !== undefined &&
          !validComparison(node.ariaDescribedbyComparison))
      )
        throw new Error('invalid normalized input');

      const location = normalizeLocation(node.location);
      counters.characters +=
        document.id.length +
        node.elementId.length +
        node.treeScope.length +
        location.path.length +
        (node.id?.length ?? 0) +
        (node.ariaDescribedby?.length ?? 0);
      if (counters.characters > MAX_AGGREGATE_CHARACTERS)
        throw new Error('invalid normalized input');

      const key = pairKey(document.id, node.treeScope, node.elementId);
      if (nodesByPairKey.has(key)) throw new Error('invalid normalized input');
      nodesByPairKey.set(key, {
        documentId: document.id,
        complete: document.complete,
        dynamicContent: document.dynamicContent,
        node: {
          elementId: node.elementId,
          treeScope: node.treeScope,
          location,
          ...(node.id === undefined ? {} : { id: node.id }),
          ...(node.ariaDescription === undefined
            ? {}
            : {
                ariaDescription: {
                  nonempty: node.ariaDescription.nonempty,
                  ...(node.ariaDescription.dynamic === undefined
                    ? {}
                    : { dynamic: node.ariaDescription.dynamic }),
                },
              }),
          ...(node.ariaDescribedby === undefined ? {} : { ariaDescribedby: node.ariaDescribedby }),
          ...(node.ariaDescribedbyComparison === undefined
            ? {}
            : { ariaDescribedbyComparison: node.ariaDescribedbyComparison }),
        },
        location,
      });

      if (node.id !== undefined) {
        const scope = idsByScope.get(node.treeScope) ?? new Map<string, number>();
        scope.set(node.id, (scope.get(node.id) ?? 0) + 1);
        idsByScope.set(node.treeScope, scope);
      }
    }
  }

  return { nodesByPairKey, idsByDocument };
}

function resolveDescribedbyTokens(
  entry: IndexedNode,
  idsByDocument: Map<string, Map<string, Map<string, number>>>,
  tokenCounter: { count: number },
): TokenResolution {
  const value = entry.node.ariaDescribedby;
  if (value === undefined) {
    return { status: 'none', tokenCount: 0, resolvedTokenCount: 0 };
  }

  const tokens = value.split(/[\t\n\f\r ]+/).filter(Boolean);
  if (tokens.length === 0) {
    return { status: 'none', tokenCount: 0, resolvedTokenCount: 0 };
  }

  let resolvedCount = 0;
  let duplicateCount = 0;
  let missingCount = 0;
  const scopeIds = idsByDocument.get(entry.documentId)?.get(entry.node.treeScope);

  for (const token of tokens) {
    if (++tokenCounter.count > ARIA_DESCRIPTION_MAX_TOKENS || token.length > 512)
      throw new Error('invalid normalized input');
    const count = scopeIds?.get(token) ?? 0;
    if (count > 1) {
      duplicateCount++;
    } else if (count === 1) {
      resolvedCount++;
    } else if (entry.complete && !entry.dynamicContent) {
      missingCount++;
    }
  }

  if (resolvedCount === tokens.length) {
    return { status: 'resolved', tokenCount: tokens.length, resolvedTokenCount: resolvedCount };
  }
  if (resolvedCount > 0) {
    return { status: 'partial', tokenCount: tokens.length, resolvedTokenCount: resolvedCount };
  }
  if (duplicateCount > 0) {
    return { status: 'duplicate', tokenCount: tokens.length, resolvedTokenCount: 0 };
  }
  if (missingCount > 0) {
    return { status: 'missing', tokenCount: tokens.length, resolvedTokenCount: 0 };
  }
  return { status: 'unknown', tokenCount: tokens.length, resolvedTokenCount: 0 };
}

/**
 * Evaluates paired normalized snapshots for changes where an existing explicit
 * aria-description is shadowed by a newly resolvable aria-describedby reference.
 *
 * This is a static review cue only: it does not parse source, execute a DOM or
 * browser, define WCAG mappings, or establish assistive-technology output.
 * Raw description text is never retained in emitted results or diagnostics.
 */
export function evaluateAriaDescriptionPrecedence(input: AriaDescriptionPrecedenceInput): {
  readonly validatorVersion: typeof ARIA_DESCRIPTION_PRECEDENCE_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly results: readonly AriaDescriptionPrecedenceResult[];
  readonly uncertain: number;
  readonly unchanged: number;
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.changedFiles)
  )
    throw new Error('invalid normalized input');

  // Validate execution provenance and reviewed rule mappings upfront.
  mapAriaRuleEvidence(input.provenance, input.mappings, []);

  const changed = indexChangedLines(input.changedFiles);
  const counters = { nodes: 0, characters: 0 };
  const tokenCounter = { count: 0 };
  const before = indexSnapshot(input.before, counters);
  const after = indexSnapshot(input.after, counters);

  const results: AriaDescriptionPrecedenceResult[] = [];
  const findings: AriaObservation[] = [];
  let uncertain = 0;
  let unchanged = 0;

  for (const [key, beforeEntry] of before.nodesByPairKey.entries()) {
    if (!beforeEntry.node.ariaDescription) continue;

    const afterEntry = after.nodesByPairKey.get(key);
    if (!afterEntry) continue;

    const base = {
      document: afterEntry.documentId,
      treeScope: afterEntry.node.treeScope,
      elementId: afterEntry.node.elementId,
      location: afterEntry.location,
    };

    const afterResolution = resolveDescribedbyTokens(afterEntry, after.idsByDocument, tokenCounter);

    // Removal of the original aria-description is distinct from a precedence change.
    if (!afterEntry.node.ariaDescription) {
      results.push({
        ...base,
        status: 'removed',
        referenceStatus: afterResolution.status,
        tokenCount: afterResolution.tokenCount,
        resolvedTokenCount: afterResolution.resolvedTokenCount,
        reason: 'description_removed',
      });
      continue;
    }

    // No aria-describedby reference present in after: nothing to shadow.
    if (afterResolution.status === 'none') continue;

    // Document-level or attribute-level dynamism/incompleteness makes resolution uncertain.
    if (afterEntry.dynamicContent) {
      uncertain++;
      results.push({
        ...base,
        status: 'uncertain',
        referenceStatus: afterResolution.status,
        tokenCount: afterResolution.tokenCount,
        resolvedTokenCount: afterResolution.resolvedTokenCount,
        reason: 'dynamic_document',
      });
      continue;
    }
    if (!afterEntry.complete) {
      uncertain++;
      results.push({
        ...base,
        status: 'uncertain',
        referenceStatus: afterResolution.status,
        tokenCount: afterResolution.tokenCount,
        resolvedTokenCount: afterResolution.resolvedTokenCount,
        reason: 'incomplete_document',
      });
      continue;
    }
    if (beforeEntry.node.ariaDescription.dynamic || afterEntry.node.ariaDescription.dynamic) {
      uncertain++;
      results.push({
        ...base,
        status: 'uncertain',
        referenceStatus: afterResolution.status,
        tokenCount: afterResolution.tokenCount,
        resolvedTokenCount: afterResolution.resolvedTokenCount,
        reason: 'dynamic_description',
      });
      continue;
    }

    // Check whether the element was already shadowed in the before snapshot.
    const beforeResolution = resolveDescribedbyTokens(
      beforeEntry,
      before.idsByDocument,
      tokenCounter,
    );
    if (beforeResolution.status === 'resolved') {
      unchanged++;
      results.push({
        ...base,
        status: 'unchanged',
        referenceStatus: afterResolution.status,
        tokenCount: afterResolution.tokenCount,
        resolvedTokenCount: afterResolution.resolvedTokenCount,
        reason: 'already_shadowed',
      });
      continue;
    }

    // Non-resolved aria-describedby tokens are uncertain.
    if (afterResolution.status !== 'resolved') {
      const reason: AriaDescriptionPrecedenceReason =
        afterResolution.status === 'partial'
          ? 'partial_reference'
          : afterResolution.status === 'duplicate'
            ? 'duplicate_reference'
            : 'unresolved_reference';
      uncertain++;
      results.push({
        ...base,
        status: 'uncertain',
        referenceStatus: afterResolution.status,
        tokenCount: afterResolution.tokenCount,
        resolvedTokenCount: afterResolution.resolvedTokenCount,
        reason,
      });
      continue;
    }

    // Caller evidence must confirm both original and replacement are nonempty and different.
    if (!beforeEntry.node.ariaDescription.nonempty || !afterEntry.node.ariaDescription.nonempty) {
      results.push({
        ...base,
        status: 'empty',
        referenceStatus: afterResolution.status,
        tokenCount: afterResolution.tokenCount,
        resolvedTokenCount: afterResolution.resolvedTokenCount,
        reason: 'original_empty',
      });
      continue;
    }

    const comparison = afterEntry.node.ariaDescribedbyComparison;
    if (comparison === undefined || comparison === 'unknown') {
      uncertain++;
      results.push({
        ...base,
        status: 'uncertain',
        referenceStatus: afterResolution.status,
        tokenCount: afterResolution.tokenCount,
        resolvedTokenCount: afterResolution.resolvedTokenCount,
        reason: 'missing_comparison_evidence',
      });
      continue;
    }
    if (comparison === 'empty') {
      results.push({
        ...base,
        status: 'empty',
        referenceStatus: afterResolution.status,
        tokenCount: afterResolution.tokenCount,
        resolvedTokenCount: afterResolution.resolvedTokenCount,
        reason: 'replacement_empty',
      });
      continue;
    }
    if (comparison === 'equivalent') {
      results.push({
        ...base,
        status: 'equivalent',
        referenceStatus: afterResolution.status,
        tokenCount: afterResolution.tokenCount,
        resolvedTokenCount: afterResolution.resolvedTokenCount,
        reason: 'replacement_equivalent',
      });
      continue;
    }

    // Only emit diagnostics for locations on the pull request's changed lines.
    if (
      matchChange(changed, afterEntry.location.path, afterEntry.location.line) !== 'changed_line'
    ) {
      unchanged++;
      results.push({
        ...base,
        status: 'unchanged',
        referenceStatus: afterResolution.status,
        tokenCount: afterResolution.tokenCount,
        resolvedTokenCount: afterResolution.resolvedTokenCount,
        reason: 'outside_changed_lines',
      });
      continue;
    }

    results.push({
      ...base,
      status: 'shadowed',
      referenceStatus: afterResolution.status,
      tokenCount: afterResolution.tokenCount,
      resolvedTokenCount: afterResolution.resolvedTokenCount,
    });
    findings.push({ rule: ARIA_DESCRIPTION_PRECEDENCE_RULE, location: afterEntry.location });
  }

  const mapped = mapAriaRuleEvidence(input.provenance, input.mappings, findings);
  return {
    validatorVersion: ARIA_DESCRIPTION_PRECEDENCE_VERSION,
    mappingVersion: mapped.mappingVersion,
    diagnostics: mapped.diagnostics,
    results,
    uncertain,
    unchanged,
  };
}
