import {
  ARIA_RELATIONSHIP_TARGETS_VERSION,
  inspectAriaRelationshipTargets,
  type AriaRelationshipDocument,
  type AriaRelationshipLocation,
  type AriaRelationshipNode,
} from './aria-relationship-targets.js';

/** Bounded offline detection of previously unique ARIA ID references made ambiguous by duplicate IDs. */
export const ARIA_DUPLICATE_ID_IMPACT_VERSION = '1.0.0';

export type AriaDuplicateIdAttribute = 'aria-labelledby' | 'aria-describedby';

export interface AriaDuplicateIdNode extends AriaRelationshipNode {
  /** Caller-supplied stable identity used to match referring nodes across revisions. */
  readonly sourceId?: string;
}

export interface AriaDuplicateIdDocument extends Omit<AriaRelationshipDocument, 'nodes'> {
  readonly nodes: readonly AriaDuplicateIdNode[];
}

export interface AriaDuplicateIdRevision {
  readonly documents: readonly AriaDuplicateIdDocument[];
}

export interface AriaDuplicateIdImpactInput {
  readonly base: AriaDuplicateIdRevision;
  readonly head: AriaDuplicateIdRevision;
}

export interface AriaDuplicateIdAffectedControl {
  readonly sourceId: string;
  readonly attribute: AriaDuplicateIdAttribute;
  readonly token: string;
  readonly baseLocation: AriaRelationshipLocation;
  readonly headLocation: AriaRelationshipLocation;
}

export interface AriaDuplicateIdImpactGroup {
  readonly document: string;
  readonly treeScope: string;
  readonly targetId: string;
  readonly baseTargetLocations: readonly AriaRelationshipLocation[];
  readonly headTargetLocations: readonly AriaRelationshipLocation[];
  readonly affectedControls: readonly AriaDuplicateIdAffectedControl[];
}

export type AriaDuplicateIdSkippedReason = 'incomplete_inventory' | 'dynamic_content';

export interface AriaDuplicateIdSkippedDocument {
  readonly document: string;
  readonly side: 'base' | 'head';
  readonly reason: AriaDuplicateIdSkippedReason;
}

export interface AriaDuplicateIdImpactReport {
  readonly validatorVersion: typeof ARIA_DUPLICATE_ID_IMPACT_VERSION;
  readonly relationshipValidatorVersion: typeof ARIA_RELATIONSHIP_TARGETS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'complete' | 'incomplete';
  readonly impacted: readonly AriaDuplicateIdImpactGroup[];
  readonly skippedDocuments: readonly AriaDuplicateIdSkippedDocument[];
}

type ResolutionStatus = 'resolved' | 'missing' | 'duplicate' | 'unknown';

interface ExtractedReference {
  readonly attribute: AriaDuplicateIdAttribute;
  readonly token: string;
  readonly status: ResolutionStatus;
}

interface ExtractedSource {
  readonly sourceId: string;
  readonly document: string;
  readonly treeScope: string;
  readonly location: AriaRelationshipLocation;
  readonly references: readonly ExtractedReference[];
}

interface ExtractedRevision {
  readonly sources: Map<string, ExtractedSource>;
  readonly targetLocations: Map<string, AriaRelationshipLocation[]>;
  readonly skippedDocuments: Map<string, AriaDuplicateIdSkippedReason>;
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

function compareLocations(a: AriaRelationshipLocation, b: AriaRelationshipLocation): number {
  return compareStrings(a.path, b.path) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0);
}

function targetKey(document: string, treeScope: string, targetId: string): string {
  return JSON.stringify([document, treeScope, targetId]);
}

function refKey(attribute: AriaDuplicateIdAttribute, token: string): string {
  return `${attribute}\0${token}`;
}

function extractRevision(revision: AriaDuplicateIdRevision): ExtractedRevision {
  if (!revision || typeof revision !== 'object' || Array.isArray(revision))
    throw new Error('invalid normalized input');

  const inspection = inspectAriaRelationshipTargets({ documents: revision.documents });
  const results = inspection.results;

  const sources = new Map<string, ExtractedSource>();
  const targetLocations = new Map<string, AriaRelationshipLocation[]>();
  const skippedDocuments = new Map<string, AriaDuplicateIdSkippedReason>();
  const seenSourceIds = new Set<string>();
  let cursor = 0;

  for (const document of revision.documents) {
    if (!document.complete) {
      skippedDocuments.set(document.id, 'incomplete_inventory');
    } else if (document.dynamicContent) {
      skippedDocuments.set(document.id, 'dynamic_content');
    }

    for (const node of document.nodes) {
      if (node.sourceId !== undefined) {
        if (!isValidSourceId(node.sourceId) || seenSourceIds.has(node.sourceId))
          throw new Error('invalid normalized input');
        seenSourceIds.add(node.sourceId);
      }

      if (node.id !== undefined) {
        const key = targetKey(document.id, node.treeScope, node.id);
        const list = targetLocations.get(key) ?? [];
        list.push(copyLocation(node.location));
        targetLocations.set(key, list);
      }

      const hasReference = node.ariaLabelledby !== undefined || node.ariaDescribedby !== undefined;
      if (!hasReference) continue;

      if (!isValidSourceId(node.sourceId)) throw new Error('invalid normalized input');

      const references: ExtractedReference[] = [];
      for (const [attribute, value] of [
        ['aria-labelledby', node.ariaLabelledby],
        ['aria-describedby', node.ariaDescribedby],
      ] as const) {
        if (value === undefined) continue;
        const expectedCount = countTokens(value);
        for (let index = 0; index < expectedCount; index++) {
          const result = results[cursor++];
          if (
            !result ||
            result.document !== document.id ||
            result.treeScope !== node.treeScope ||
            result.attribute !== attribute ||
            !sameLocation(result.location, node.location)
          )
            throw new Error('invalid normalized input');
          references.push({
            attribute,
            token: result.token,
            status: result.status,
          });
        }
      }

      sources.set(node.sourceId, {
        sourceId: node.sourceId,
        document: document.id,
        treeScope: node.treeScope,
        location: copyLocation(node.location),
        references,
      });
    }
  }

  if (cursor !== results.length) throw new Error('invalid normalized input');

  for (const locations of targetLocations.values()) {
    locations.sort(compareLocations);
  }

  return { sources, targetLocations, skippedDocuments };
}

/**
 * Compares complete, static base and head document inventories using
 * `inspectAriaRelationshipTargets` to identify previously unique
 * `aria-labelledby` and `aria-describedby` references made ambiguous by a
 * newly duplicated ID in the same document and tree scope.
 *
 * Does not parse source, run a browser, or infer rendered accessible names.
 */
export function detectAriaDuplicateIdImpacts(
  input: AriaDuplicateIdImpactInput,
): AriaDuplicateIdImpactReport {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');

  const base = extractRevision(input.base);
  const head = extractRevision(input.head);

  const skippedDocuments: AriaDuplicateIdSkippedDocument[] = [];
  const skippedDocumentIds = new Set<string>();

  for (const [document, reason] of base.skippedDocuments) {
    skippedDocumentIds.add(document);
    skippedDocuments.push({ document, side: 'base', reason });
  }
  for (const [document, reason] of head.skippedDocuments) {
    skippedDocumentIds.add(document);
    skippedDocuments.push({ document, side: 'head', reason });
  }
  skippedDocuments.sort(
    (a, b) => compareStrings(a.document, b.document) || compareStrings(a.side, b.side),
  );

  interface MutableGroup {
    readonly document: string;
    readonly treeScope: string;
    readonly targetId: string;
    readonly baseTargetLocations: readonly AriaRelationshipLocation[];
    readonly headTargetLocations: readonly AriaRelationshipLocation[];
    readonly affectedByKey: Map<string, AriaDuplicateIdAffectedControl>;
  }

  const groups = new Map<string, MutableGroup>();

  for (const [sourceId, baseSource] of base.sources) {
    const headSource = head.sources.get(sourceId);
    if (!headSource) continue;
    if (baseSource.document !== headSource.document) continue;
    if (baseSource.treeScope !== headSource.treeScope) continue;
    if (skippedDocumentIds.has(baseSource.document)) continue;

    const uniquelyResolvedInBase = new Set<string>();
    for (const ref of baseSource.references) {
      if (ref.status === 'resolved') {
        uniquelyResolvedInBase.add(refKey(ref.attribute, ref.token));
      }
    }
    if (uniquelyResolvedInBase.size === 0) continue;

    for (const ref of headSource.references) {
      if (ref.status !== 'duplicate') continue;
      const rKey = refKey(ref.attribute, ref.token);
      if (!uniquelyResolvedInBase.has(rKey)) continue;

      const gKey = targetKey(headSource.document, headSource.treeScope, ref.token);
      let group = groups.get(gKey);
      if (!group) {
        group = {
          document: headSource.document,
          treeScope: headSource.treeScope,
          targetId: ref.token,
          baseTargetLocations: (base.targetLocations.get(gKey) ?? []).map(copyLocation),
          headTargetLocations: (head.targetLocations.get(gKey) ?? []).map(copyLocation),
          affectedByKey: new Map(),
        };
        groups.set(gKey, group);
      }

      const controlKey = JSON.stringify([sourceId, ref.attribute, ref.token]);
      if (!group.affectedByKey.has(controlKey)) {
        group.affectedByKey.set(controlKey, {
          sourceId,
          attribute: ref.attribute,
          token: ref.token,
          baseLocation: copyLocation(baseSource.location),
          headLocation: copyLocation(headSource.location),
        });
      }
    }
  }

  const impacted: AriaDuplicateIdImpactGroup[] = [...groups.values()]
    .sort(
      (a, b) =>
        compareStrings(a.document, b.document) ||
        compareStrings(a.treeScope, b.treeScope) ||
        compareStrings(a.targetId, b.targetId),
    )
    .map((group) => ({
      document: group.document,
      treeScope: group.treeScope,
      targetId: group.targetId,
      baseTargetLocations: group.baseTargetLocations,
      headTargetLocations: group.headTargetLocations,
      affectedControls: [...group.affectedByKey.values()].sort(
        (a, b) =>
          compareStrings(a.sourceId, b.sourceId) ||
          compareStrings(a.attribute, b.attribute) ||
          compareStrings(a.token, b.token),
      ),
    }));

  return {
    validatorVersion: ARIA_DUPLICATE_ID_IMPACT_VERSION,
    relationshipValidatorVersion: ARIA_RELATIONSHIP_TARGETS_VERSION,
    evidenceLevel: 'static_tool',
    status: skippedDocuments.length > 0 ? 'incomplete' : 'complete',
    impacted,
    skippedDocuments,
  };
}
