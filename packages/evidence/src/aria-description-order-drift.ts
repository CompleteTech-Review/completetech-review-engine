import {
  ARIA_RELATIONSHIP_TARGETS_VERSION,
  inspectAriaRelationshipTargets,
  type AriaRelationshipDocument,
  type AriaRelationshipLocation,
  type AriaRelationshipNode,
} from './aria-relationship-targets.js';

/** Bounded offline detection of pure aria-describedby ordered-text drift across revisions. */
export const ARIA_DESCRIPTION_ORDER_DRIFT_VERSION = '1.0.0';

export interface AriaDescriptionOrderNode extends AriaRelationshipNode {
  /** Caller-supplied stable identity used to pair aria-describedby hosts across revisions. */
  readonly sourceId?: string;
  /** Caller-resolved description text for target nodes; never copied into diagnostics. */
  readonly descriptionText?: string;
}

export interface AriaDescriptionOrderDocument extends Omit<AriaRelationshipDocument, 'nodes'> {
  readonly nodes: readonly AriaDescriptionOrderNode[];
}

export interface AriaDescriptionOrderRevision {
  readonly documents: readonly AriaDescriptionOrderDocument[];
}

export interface AriaDescriptionOrderInput {
  readonly before: AriaDescriptionOrderRevision;
  readonly after: AriaDescriptionOrderRevision;
}

export interface AriaDescriptionOrderEndpoint {
  readonly document: string;
  readonly treeScope: string;
  readonly location: AriaRelationshipLocation;
  readonly tokens: readonly string[];
}

export type AriaDescriptionOrderIndeterminateReason =
  | 'scope_changed'
  | 'incomplete_inventory'
  | 'dynamic_content'
  | 'unknown_target'
  | 'ambiguous_target'
  | 'repeated_token'
  | 'missing_description_text'
  | 'description_text_changed';

export type AriaDescriptionOrderStatus =
  'unchanged' | 'reordered' | 'target_set_changed' | 'target_missing' | 'indeterminate';

export interface AriaDescriptionOrderResult {
  readonly sourceId: string;
  readonly status: AriaDescriptionOrderStatus;
  readonly impact: 'potential_description_change' | 'none';
  readonly reason?: AriaDescriptionOrderIndeterminateReason;
  readonly before: AriaDescriptionOrderEndpoint;
  readonly after: AriaDescriptionOrderEndpoint;
  readonly addedTargets: readonly string[];
  readonly removedTargets: readonly string[];
  readonly missingTargets: readonly string[];
}

export interface AriaDescriptionOrderUnpairedSource {
  readonly sourceId: string;
  readonly side: 'before' | 'after';
  readonly endpoint: AriaDescriptionOrderEndpoint;
}

export interface AriaDescriptionOrderReport {
  readonly validatorVersion: typeof ARIA_DESCRIPTION_ORDER_DRIFT_VERSION;
  readonly relationshipValidatorVersion: typeof ARIA_RELATIONSHIP_TARGETS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly results: readonly AriaDescriptionOrderResult[];
  readonly reordered: readonly AriaDescriptionOrderResult[];
  readonly indeterminate: readonly AriaDescriptionOrderResult[];
  readonly unpairedSources: readonly AriaDescriptionOrderUnpairedSource[];
}

interface ExtractedToken {
  readonly token: string;
  readonly status: 'resolved' | 'missing' | 'duplicate' | 'unknown';
  readonly normalizedText?: string;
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

const MAX_DESCRIPTION_TEXT_LENGTH = 100_000;
const MAX_REVISION_CHARACTERS = 1_000_000;

function isValidSourceId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function isValidDescriptionText(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_DESCRIPTION_TEXT_LENGTH) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 12 && code !== 13) || code === 127)
      return false;
  }
  return true;
}

function normalizeText(value: string): string {
  return value
    .split(/[\t\n\f\r ]+/)
    .filter(Boolean)
    .join(' ');
}

function targetKey(document: string, treeScope: string, id: string): string {
  return JSON.stringify([document, treeScope, id]);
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

function sameSequence(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function extractRevision(revision: AriaDescriptionOrderRevision): Map<string, ExtractedSource> {
  if (!revision || typeof revision !== 'object' || Array.isArray(revision))
    throw new Error('invalid normalized input');

  const inspection = inspectAriaRelationshipTargets({ documents: revision.documents });
  const describedbyResults = inspection.results.filter(
    (result) => result.attribute === 'aria-describedby',
  );

  let characters = 0;
  const targetTexts = new Map<string, string>();
  const targetCounts = new Map<string, number>();

  for (const document of revision.documents) {
    for (const node of document.nodes) {
      characters +=
        document.id.length +
        node.treeScope.length +
        node.location.path.length +
        (node.id?.length ?? 0) +
        (node.ariaLabelledby?.length ?? 0) +
        (node.ariaDescribedby?.length ?? 0);

      if (node.sourceId !== undefined) {
        if (!isValidSourceId(node.sourceId)) throw new Error('invalid normalized input');
        characters += node.sourceId.length;
      }

      if (node.descriptionText !== undefined) {
        if (!isValidDescriptionText(node.descriptionText))
          throw new Error('invalid normalized input');
        characters += node.descriptionText.length;
      }

      if (characters > MAX_REVISION_CHARACTERS) throw new Error('invalid normalized input');

      if (node.id !== undefined) {
        const key = targetKey(document.id, node.treeScope, node.id);
        targetCounts.set(key, (targetCounts.get(key) ?? 0) + 1);
        if (node.descriptionText !== undefined) {
          targetTexts.set(key, normalizeText(node.descriptionText));
        }
      }
    }
  }

  const sources = new Map<string, ExtractedSource>();
  let cursor = 0;

  for (const document of revision.documents) {
    for (const node of document.nodes) {
      if (node.ariaDescribedby === undefined) {
        if (node.sourceId !== undefined) {
          if (sources.has(node.sourceId)) throw new Error('invalid normalized input');
        }
        continue;
      }

      if (!isValidSourceId(node.sourceId) || sources.has(node.sourceId))
        throw new Error('invalid normalized input');

      const expectedCount = countTokens(node.ariaDescribedby);
      const tokens: ExtractedToken[] = [];
      for (let index = 0; index < expectedCount; index++) {
        const result = describedbyResults[cursor++];
        if (
          !result ||
          result.document !== document.id ||
          result.treeScope !== node.treeScope ||
          !sameLocation(result.location, node.location)
        )
          throw new Error('invalid normalized input');

        const key = targetKey(result.document, result.treeScope, result.token);
        const normalizedText =
          result.status === 'resolved' && targetCounts.get(key) === 1
            ? targetTexts.get(key)
            : undefined;
        tokens.push({
          token: result.token,
          status: result.status,
          ...(normalizedText === undefined ? {} : { normalizedText }),
        });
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

  if (cursor !== describedbyResults.length) throw new Error('invalid normalized input');

  return sources;
}

function toEndpoint(entry: ExtractedSource): AriaDescriptionOrderEndpoint {
  return {
    document: entry.document,
    treeScope: entry.treeScope,
    location: copyLocation(entry.location),
    tokens: entry.tokens.map((entryToken) => entryToken.token),
  };
}

function classifyPair(before: ExtractedSource, after: ExtractedSource): AriaDescriptionOrderResult {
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

  if (allTokens.some((entry) => entry.normalizedText === undefined))
    return {
      ...base,
      status: 'indeterminate',
      impact: 'none',
      reason: 'missing_description_text',
    };

  const beforeTexts = before.tokens.map((entry) => entry.normalizedText!);
  const afterTexts = after.tokens.map((entry) => entry.normalizedText!);

  const sortedBeforeTexts = [...beforeTexts].sort(compareStrings);
  const sortedAfterTexts = [...afterTexts].sort(compareStrings);
  if (!sameSequence(sortedBeforeTexts, sortedAfterTexts))
    return {
      ...base,
      status: 'indeterminate',
      impact: 'none',
      reason: 'description_text_changed',
    };

  if (sameSequence(beforeTokens, afterTokens) || sameSequence(beforeTexts, afterTexts))
    return { ...base, status: 'unchanged', impact: 'none' };

  return { ...base, status: 'reordered', impact: 'potential_description_change' };
}

/**
 * Compares ordered caller-resolved aria-describedby text across two normalized snapshots.
 * Reuses inspectAriaRelationshipTargets for document/tree-scope resolution.
 * Never copies description text into diagnostics; reports static_tool evidence only.
 */
export function detectAriaDescriptionOrderDrift(
  input: AriaDescriptionOrderInput,
): AriaDescriptionOrderReport {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');

  const beforeSources = extractRevision(input.before);
  const afterSources = extractRevision(input.after);

  const allIds = [...new Set([...beforeSources.keys(), ...afterSources.keys()])].sort(
    compareStrings,
  );
  const results: AriaDescriptionOrderResult[] = [];
  const unpairedSources: AriaDescriptionOrderUnpairedSource[] = [];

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
    validatorVersion: ARIA_DESCRIPTION_ORDER_DRIFT_VERSION,
    relationshipValidatorVersion: ARIA_RELATIONSHIP_TARGETS_VERSION,
    evidenceLevel: 'static_tool',
    results,
    reordered: results.filter((result) => result.status === 'reordered'),
    indeterminate: results.filter((result) => result.status === 'indeterminate'),
    unpairedSources,
  };
}
