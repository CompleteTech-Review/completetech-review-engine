import {
  ARIA_RELATIONSHIP_TARGETS_VERSION,
  inspectAriaRelationshipTargets,
  type AriaRelationshipDocument,
  type AriaRelationshipLocation,
  type AriaRelationshipNode,
} from './aria-relationship-targets.js';

/** Bounded offline detection of aria-labelledby membership loss across revisions. */
export const ARIA_LABEL_MEMBERSHIP_LOSS_VERSION = '1.0.0';

export interface AriaLabelMembershipLossNode extends AriaRelationshipNode {
  /** Caller-supplied stable identity used to pair aria-labelledby hosts across revisions. */
  readonly sourceId?: string;
}

export interface AriaLabelMembershipLossDocument extends Omit<AriaRelationshipDocument, 'nodes'> {
  readonly nodes: readonly AriaLabelMembershipLossNode[];
}

export interface AriaLabelMembershipLossRevision {
  readonly documents: readonly AriaLabelMembershipLossDocument[];
}

export interface AriaLabelMembershipLossInput {
  readonly before: AriaLabelMembershipLossRevision;
  readonly after: AriaLabelMembershipLossRevision;
}

export interface AriaLabelMembershipLossEndpoint {
  readonly document: string;
  readonly treeScope: string;
  readonly location: AriaRelationshipLocation;
  readonly tokens: readonly string[];
}

export interface AriaLabelMembershipLossTarget {
  readonly id: string;
  readonly location: AriaRelationshipLocation;
}

export type AriaLabelMembershipLossUncertainReason =
  | 'ambiguous_host_pairing'
  | 'scope_changed'
  | 'incomplete_inventory'
  | 'dynamic_content'
  | 'duplicate_target'
  | 'unresolved_target'
  | 'repeated_token';

export type AriaLabelMembershipLossStatus =
  | 'unchanged'
  | 'reordered'
  | 'added_only'
  | 'membership_lost'
  | 'no_surviving_target'
  | 'uncertain';

export interface AriaLabelMembershipLossResult {
  readonly sourceId: string;
  readonly status: AriaLabelMembershipLossStatus;
  readonly impact: 'potential_naming_change' | 'none';
  readonly reason?: AriaLabelMembershipLossUncertainReason;
  readonly before?: AriaLabelMembershipLossEndpoint;
  readonly after?: AriaLabelMembershipLossEndpoint;
  readonly lostTargets: readonly AriaLabelMembershipLossTarget[];
  readonly survivingTargets: readonly string[];
  readonly addedTargets: readonly string[];
}

export interface AriaLabelMembershipLossUnpairedSource {
  readonly sourceId: string;
  readonly side: 'before' | 'after';
  readonly endpoint: AriaLabelMembershipLossEndpoint;
}

export interface AriaLabelMembershipLossReport {
  readonly validatorVersion: typeof ARIA_LABEL_MEMBERSHIP_LOSS_VERSION;
  readonly relationshipValidatorVersion: typeof ARIA_RELATIONSHIP_TARGETS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly results: readonly AriaLabelMembershipLossResult[];
  readonly lost: readonly AriaLabelMembershipLossResult[];
  readonly uncertain: readonly AriaLabelMembershipLossResult[];
  readonly unpairedSources: readonly AriaLabelMembershipLossUnpairedSource[];
}

interface ExtractedToken {
  readonly token: string;
  readonly status: 'resolved' | 'missing' | 'duplicate' | 'unknown';
  readonly targetLocation?: AriaRelationshipLocation;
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

interface ExtractedRevision {
  readonly sourcesById: Map<string, ExtractedSource[]>;
  readonly ambiguousIds: Set<string>;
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

function extractRevision(revision: AriaLabelMembershipLossRevision): ExtractedRevision {
  if (!revision || typeof revision !== 'object' || Array.isArray(revision))
    throw new Error('invalid normalized input');

  const inspection = inspectAriaRelationshipTargets({ documents: revision.documents });
  const labelledbyResults = inspection.results.filter(
    (result) => result.attribute === 'aria-labelledby',
  );

  const sourcesById = new Map<string, ExtractedSource[]>();
  const seenIds = new Set<string>();
  const ambiguousIds = new Set<string>();
  let cursor = 0;

  for (const document of revision.documents) {
    const uniqueTargetLocations = new Map<string, Map<string, AriaRelationshipLocation>>();
    const idCounts = new Map<string, Map<string, number>>();
    for (const node of document.nodes) {
      if (node.id === undefined) continue;
      const counts = idCounts.get(node.treeScope) ?? new Map<string, number>();
      const nextCount = (counts.get(node.id) ?? 0) + 1;
      counts.set(node.id, nextCount);
      idCounts.set(node.treeScope, counts);

      const locations =
        uniqueTargetLocations.get(node.treeScope) ?? new Map<string, AriaRelationshipLocation>();
      if (nextCount === 1) {
        locations.set(node.id, copyLocation(node.location));
      } else {
        locations.delete(node.id);
      }
      uniqueTargetLocations.set(node.treeScope, locations);
    }

    for (const node of document.nodes) {
      if (node.sourceId !== undefined && !isValidSourceId(node.sourceId))
        throw new Error('invalid normalized input');

      if (node.ariaLabelledby === undefined) {
        if (node.sourceId !== undefined) {
          if (seenIds.has(node.sourceId)) ambiguousIds.add(node.sourceId);
          seenIds.add(node.sourceId);
        }
        continue;
      }

      if (!isValidSourceId(node.sourceId)) throw new Error('invalid normalized input');

      if (seenIds.has(node.sourceId)) ambiguousIds.add(node.sourceId);
      seenIds.add(node.sourceId);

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
        const targetLocation =
          result.status === 'resolved'
            ? uniqueTargetLocations.get(node.treeScope)?.get(result.token)
            : undefined;
        tokens.push({
          token: result.token,
          status: result.status,
          ...(targetLocation === undefined ? {} : { targetLocation }),
        });
      }

      const list = sourcesById.get(node.sourceId) ?? [];
      list.push({
        sourceId: node.sourceId,
        document: document.id,
        treeScope: node.treeScope,
        complete: document.complete,
        dynamicContent: document.dynamicContent,
        location: copyLocation(node.location),
        tokens,
      });
      sourcesById.set(node.sourceId, list);
    }
  }

  if (cursor !== labelledbyResults.length) throw new Error('invalid normalized input');

  return { sourcesById, ambiguousIds };
}

function toEndpoint(entry: ExtractedSource): AriaLabelMembershipLossEndpoint {
  return {
    document: entry.document,
    treeScope: entry.treeScope,
    location: copyLocation(entry.location),
    tokens: entry.tokens.map((entryToken) => entryToken.token),
  };
}

function classifyPair(
  before: ExtractedSource,
  after: ExtractedSource,
): AriaLabelMembershipLossResult {
  const beforeEndpoint = toEndpoint(before);
  const afterEndpoint = toEndpoint(after);
  const base = {
    sourceId: before.sourceId,
    before: beforeEndpoint,
    after: afterEndpoint,
    lostTargets: [] as readonly AriaLabelMembershipLossTarget[],
    survivingTargets: [] as readonly string[],
    addedTargets: [] as readonly string[],
  };

  if (before.document !== after.document || before.treeScope !== after.treeScope)
    return { ...base, status: 'uncertain', impact: 'none', reason: 'scope_changed' };

  if (!before.complete || !after.complete)
    return { ...base, status: 'uncertain', impact: 'none', reason: 'incomplete_inventory' };

  if (before.dynamicContent || after.dynamicContent)
    return { ...base, status: 'uncertain', impact: 'none', reason: 'dynamic_content' };

  const allTokens = [...before.tokens, ...after.tokens];
  if (allTokens.some((entry) => entry.status === 'duplicate'))
    return { ...base, status: 'uncertain', impact: 'none', reason: 'duplicate_target' };

  if (allTokens.some((entry) => entry.status === 'missing' || entry.status === 'unknown'))
    return { ...base, status: 'uncertain', impact: 'none', reason: 'unresolved_target' };

  if (hasRepeatedToken(before.tokens) || hasRepeatedToken(after.tokens))
    return { ...base, status: 'uncertain', impact: 'none', reason: 'repeated_token' };

  const beforeTokens = beforeEndpoint.tokens;
  const afterTokens = afterEndpoint.tokens;
  const beforeSet = new Set(beforeTokens);
  const afterSet = new Set(afterTokens);

  const survivingTargets = beforeTokens.filter((token) => afterSet.has(token));
  const addedTargets = afterTokens.filter((token) => !beforeSet.has(token));
  const lostTargets: AriaLabelMembershipLossTarget[] = [];

  for (const entry of before.tokens) {
    if (!afterSet.has(entry.token) && entry.targetLocation !== undefined) {
      lostTargets.push({ id: entry.token, location: copyLocation(entry.targetLocation) });
    }
  }

  if (lostTargets.length > 0) {
    if (survivingTargets.length > 0) {
      return {
        ...base,
        status: 'membership_lost',
        impact: 'potential_naming_change',
        lostTargets,
        survivingTargets,
        addedTargets,
      };
    }
    return {
      ...base,
      status: 'no_surviving_target',
      impact: 'none',
      lostTargets,
      survivingTargets,
      addedTargets,
    };
  }

  if (addedTargets.length > 0) {
    return {
      ...base,
      status: 'added_only',
      impact: 'none',
      survivingTargets,
      addedTargets,
    };
  }

  const unchanged =
    beforeTokens.length === afterTokens.length &&
    beforeTokens.every((token, index) => token === afterTokens[index]);

  if (unchanged) {
    return { ...base, status: 'unchanged', impact: 'none', survivingTargets };
  }

  return { ...base, status: 'reordered', impact: 'none', survivingTargets };
}

/**
 * Compares explicit aria-labelledby target membership across two normalized snapshots.
 * Reuses inspectAriaRelationshipTargets for document/tree-scope resolution.
 * Reports lost unique resolved targets and their prior target locations once per host
 * when at least one other resolved target survives. Computes no accessible name,
 * WCAG violation, or browser behavior.
 */
export function detectAriaLabelMembershipLoss(
  input: AriaLabelMembershipLossInput,
): AriaLabelMembershipLossReport {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');

  const before = extractRevision(input.before);
  const after = extractRevision(input.after);

  const allIds = [
    ...new Set([
      ...before.sourcesById.keys(),
      ...after.sourcesById.keys(),
      ...before.ambiguousIds,
      ...after.ambiguousIds,
    ]),
  ].sort(compareStrings);

  const results: AriaLabelMembershipLossResult[] = [];
  const unpairedSources: AriaLabelMembershipLossUnpairedSource[] = [];

  for (const sourceId of allIds) {
    const beforeList = before.sourcesById.get(sourceId) ?? [];
    const afterList = after.sourcesById.get(sourceId) ?? [];
    const isAmbiguous =
      before.ambiguousIds.has(sourceId) ||
      after.ambiguousIds.has(sourceId) ||
      beforeList.length > 1 ||
      afterList.length > 1;

    if (isAmbiguous) {
      if (beforeList.length === 0 && afterList.length === 0) continue;
      results.push({
        sourceId,
        status: 'uncertain',
        impact: 'none',
        reason: 'ambiguous_host_pairing',
        ...(beforeList.length === 1 ? { before: toEndpoint(beforeList[0]!) } : {}),
        ...(afterList.length === 1 ? { after: toEndpoint(afterList[0]!) } : {}),
        lostTargets: [],
        survivingTargets: [],
        addedTargets: [],
      });
      continue;
    }

    const beforeEntry = beforeList[0];
    const afterEntry = afterList[0];
    if (beforeEntry && afterEntry) {
      results.push(classifyPair(beforeEntry, afterEntry));
    } else if (beforeEntry) {
      unpairedSources.push({ sourceId, side: 'before', endpoint: toEndpoint(beforeEntry) });
    } else if (afterEntry) {
      unpairedSources.push({ sourceId, side: 'after', endpoint: toEndpoint(afterEntry) });
    }
  }

  return {
    validatorVersion: ARIA_LABEL_MEMBERSHIP_LOSS_VERSION,
    relationshipValidatorVersion: ARIA_RELATIONSHIP_TARGETS_VERSION,
    evidenceLevel: 'static_tool',
    results,
    lost: results.filter((result) => result.status === 'membership_lost'),
    uncertain: results.filter((result) => result.status === 'uncertain'),
    unpairedSources,
  };
}
