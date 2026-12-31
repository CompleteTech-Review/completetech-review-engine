import {
  ARIA_RELATIONSHIP_TARGETS_VERSION,
  inspectAriaRelationshipTargets,
  type AriaRelationshipDocument,
  type AriaRelationshipLocation,
  type AriaRelationshipNode,
} from './aria-relationship-targets.js';

/** Bounded offline detection of pure aria-labelledby IDREF order changes across revisions. */
export const ARIA_LABEL_ORDER_CHANGE_VERSION = '1.0.0';

export interface AriaLabelOrderNode extends AriaRelationshipNode {
  /** Caller-supplied stable identity used to pair aria-labelledby hosts across revisions. */
  readonly sourceId?: string;
}

export interface AriaLabelOrderDocument extends Omit<AriaRelationshipDocument, 'nodes'> {
  readonly nodes: readonly AriaLabelOrderNode[];
}

export interface AriaLabelOrderRevision {
  readonly documents: readonly AriaLabelOrderDocument[];
}

export interface AriaLabelOrderInput {
  readonly before: AriaLabelOrderRevision;
  readonly after: AriaLabelOrderRevision;
}

export interface AriaLabelOrderEndpoint {
  readonly document: string;
  readonly treeScope: string;
  readonly location: AriaRelationshipLocation;
  readonly tokens: readonly string[];
}

export type AriaLabelOrderIndeterminateReason =
  | 'scope_changed'
  | 'incomplete_inventory'
  | 'dynamic_content'
  | 'unknown_target'
  | 'ambiguous_target'
  | 'repeated_token';

export type AriaLabelOrderStatus =
  'unchanged' | 'reordered' | 'target_set_changed' | 'target_missing' | 'indeterminate';

export interface AriaLabelOrderResult {
  readonly sourceId: string;
  readonly status: AriaLabelOrderStatus;
  readonly impact: 'potential_naming_change' | 'none';
  readonly reason?: AriaLabelOrderIndeterminateReason;
  readonly before: AriaLabelOrderEndpoint;
  readonly after: AriaLabelOrderEndpoint;
  readonly addedTargets: readonly string[];
  readonly removedTargets: readonly string[];
  readonly missingTargets: readonly string[];
}

export interface AriaLabelOrderUnpairedSource {
  readonly sourceId: string;
  readonly side: 'before' | 'after';
  readonly endpoint: AriaLabelOrderEndpoint;
}

export interface AriaLabelOrderReport {
  readonly validatorVersion: typeof ARIA_LABEL_ORDER_CHANGE_VERSION;
  readonly relationshipValidatorVersion: typeof ARIA_RELATIONSHIP_TARGETS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly results: readonly AriaLabelOrderResult[];
  readonly reordered: readonly AriaLabelOrderResult[];
  readonly indeterminate: readonly AriaLabelOrderResult[];
  readonly unpairedSources: readonly AriaLabelOrderUnpairedSource[];
}

interface ExtractedToken {
  readonly token: string;
  readonly status: 'resolved' | 'missing' | 'duplicate' | 'unknown';
}

interface ExtractedSource {
  readonly sourceId: string;
  readonly document: string;
  readonly treeScope: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly location: AriaRelationshipLocation;
  readonly tokens: readonly ExtractedToken[];
}

function isValidSourceId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function copyLocation(location: AriaRelationshipLocation): AriaRelationshipLocation {
  return {
    path: location.path,
    line: location.line,
    ...(location.column === undefined ? {} : { column: location.column }),
  };
}

function sameLocation(a: AriaRelationshipLocation, b: AriaRelationshipLocation): boolean {
  return a.path === b.path && a.line === b.line && a.column === b.column;
}

function countTokens(value: string): number {
  return value.split(/[\t\n\f\r ]+/).filter(Boolean).length;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasRepeatedToken(tokens: readonly ExtractedToken[]): boolean {
  const seen = new Set<string>();
  for (const entry of tokens) {
    if (seen.has(entry.token)) return true;
    seen.add(entry.token);
  }
  return false;
}

function extractRevision(revision: AriaLabelOrderRevision): Map<string, ExtractedSource> {
  if (!revision || typeof revision !== 'object' || Array.isArray(revision))
    throw new Error('invalid normalized input');

  const inspection = inspectAriaRelationshipTargets({ documents: revision.documents });
  const labelledbyResults = inspection.results.filter(
    (result) => result.attribute === 'aria-labelledby',
  );

  const sources = new Map<string, ExtractedSource>();
  let cursor = 0;

  for (const document of revision.documents) {
    for (const node of document.nodes) {
      if (node.sourceId !== undefined && !isValidSourceId(node.sourceId))
        throw new Error('invalid normalized input');

      if (node.ariaLabelledby === undefined) {
        if (node.sourceId !== undefined) {
          if (sources.has(node.sourceId)) throw new Error('invalid normalized input');
        }
        continue;
      }

      if (!isValidSourceId(node.sourceId) || sources.has(node.sourceId))
        throw new Error('invalid normalized input');

      const expectedCount = countTokens(node.ariaLabelledby);
      const tokens: ExtractedToken[] = [];
      for (let index = 0; index < expectedCount; index++) {
        const result = labelledbyResults[cursor++];
        if (
          !result ||
          result.document !== document.id ||
          result.treeScope !== node.treeScope ||
          !sameLocation(result.location, node.location)
        )
          throw new Error('invalid normalized input');
        tokens.push({ token: result.token, status: result.status });
      }

      sources.set(node.sourceId, {
        sourceId: node.sourceId,
        document: document.id,
        treeScope: node.treeScope,
        complete: document.complete,
        dynamicContent: document.dynamicContent,
        location: copyLocation(node.location),
        tokens,
      });
    }
  }

  if (cursor !== labelledbyResults.length) throw new Error('invalid normalized input');

  return sources;
}

function toEndpoint(entry: ExtractedSource): AriaLabelOrderEndpoint {
  return {
    document: entry.document,
    treeScope: entry.treeScope,
    location: copyLocation(entry.location),
    tokens: entry.tokens.map((entryToken) => entryToken.token),
  };
}

function classifyPair(before: ExtractedSource, after: ExtractedSource): AriaLabelOrderResult {
  const beforeEndpoint = toEndpoint(before);
  const afterEndpoint = toEndpoint(after);
  const base = {
    sourceId: before.sourceId,
    before: beforeEndpoint,
    after: afterEndpoint,
    addedTargets: [] as readonly string[],
    removedTargets: [] as readonly string[],
    missingTargets: [] as readonly string[],
  };

  if (before.document !== after.document || before.treeScope !== after.treeScope)
    return { ...base, status: 'indeterminate', impact: 'none', reason: 'scope_changed' };

  if (!before.complete || !after.complete)
    return { ...base, status: 'indeterminate', impact: 'none', reason: 'incomplete_inventory' };

  if (before.dynamicContent || after.dynamicContent)
    return { ...base, status: 'indeterminate', impact: 'none', reason: 'dynamic_content' };

  const allTokens = [...before.tokens, ...after.tokens];
  if (allTokens.some((entry) => entry.status === 'duplicate'))
    return { ...base, status: 'indeterminate', impact: 'none', reason: 'ambiguous_target' };

  if (allTokens.some((entry) => entry.status === 'unknown'))
    return { ...base, status: 'indeterminate', impact: 'none', reason: 'unknown_target' };

  const missingSet = new Set<string>();
  for (const entry of allTokens) {
    if (entry.status === 'missing') missingSet.add(entry.token);
  }
  if (missingSet.size > 0)
    return {
      ...base,
      status: 'target_missing',
      impact: 'none',
      missingTargets: [...missingSet].sort(compareStrings),
    };

  if (hasRepeatedToken(before.tokens) || hasRepeatedToken(after.tokens))
    return { ...base, status: 'indeterminate', impact: 'none', reason: 'repeated_token' };

  const beforeTokens = beforeEndpoint.tokens;
  const afterTokens = afterEndpoint.tokens;
  const beforeSet = new Set(beforeTokens);
  const afterSet = new Set(afterTokens);

  const addedTargets = afterTokens.filter((token) => !beforeSet.has(token));
  const removedTargets = beforeTokens.filter((token) => !afterSet.has(token));
  if (addedTargets.length > 0 || removedTargets.length > 0)
    return {
      ...base,
      status: 'target_set_changed',
      impact: 'none',
      addedTargets,
      removedTargets,
    };

  const unchanged =
    beforeTokens.length === afterTokens.length &&
    beforeTokens.every((token, index) => token === afterTokens[index]);

  if (unchanged) return { ...base, status: 'unchanged', impact: 'none' };

  return { ...base, status: 'reordered', impact: 'potential_naming_change' };
}

/**
 * Compares explicit aria-labelledby token order across two normalized snapshots.
 * Reuses inspectAriaRelationshipTargets for document/tree-scope resolution.
 * Reports potential naming changes only; computes no browser output or WCAG violation.
 */
export function detectAriaLabelOrderChanges(input: AriaLabelOrderInput): AriaLabelOrderReport {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');

  const beforeSources = extractRevision(input.before);
  const afterSources = extractRevision(input.after);

  const allIds = [...new Set([...beforeSources.keys(), ...afterSources.keys()])].sort(
    compareStrings,
  );
  const results: AriaLabelOrderResult[] = [];
  const unpairedSources: AriaLabelOrderUnpairedSource[] = [];

  for (const sourceId of allIds) {
    const before = beforeSources.get(sourceId);
    const after = afterSources.get(sourceId);
    if (before && after) {
      results.push(classifyPair(before, after));
    } else if (before) {
      unpairedSources.push({ sourceId, side: 'before', endpoint: toEndpoint(before) });
    } else if (after) {
      unpairedSources.push({ sourceId, side: 'after', endpoint: toEndpoint(after) });
    }
  }

  return {
    validatorVersion: ARIA_LABEL_ORDER_CHANGE_VERSION,
    relationshipValidatorVersion: ARIA_RELATIONSHIP_TARGETS_VERSION,
    evidenceLevel: 'static_tool',
    results,
    reordered: results.filter((result) => result.status === 'reordered'),
    indeterminate: results.filter((result) => result.status === 'indeterminate'),
    unpairedSources,
  };
}
