import {
  inspectAriaRelationshipTargets,
  type AriaRelationshipDocument,
  type AriaRelationshipInput,
  type AriaRelationshipLocation,
} from './aria-relationship-targets.js';

export interface StableAriaNodeIdentity {
  readonly stableId: string;
  readonly document: string;
  readonly treeScope: string;
  readonly location: AriaRelationshipLocation;
}
export interface AriaReferenceTargetReuseInput {
  readonly before: AriaRelationshipInput;
  readonly after: AriaRelationshipInput;
  readonly stableNodeIdentities: {
    readonly before: readonly StableAriaNodeIdentity[];
    readonly after: readonly StableAriaNodeIdentity[];
  };
}
export interface AriaReferenceTargetReuseResult {
  readonly document: string;
  readonly treeScope: string;
  readonly attribute: 'aria-labelledby' | 'aria-describedby';
  readonly token: string;
  readonly referencing: {
    readonly before?: AriaRelationshipLocation;
    readonly after?: AriaRelationshipLocation;
  };
  readonly status: 'changed' | 'unchanged' | 'uncertain';
}
export interface AriaReferenceTargetReuseObservation extends AriaReferenceTargetReuseResult {
  readonly status: 'changed';
  readonly target: {
    readonly before: AriaRelationshipLocation;
    readonly after: AriaRelationshipLocation;
  };
}

function validLabel(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
}
function locationKey(document: string, scope: string, location: AriaRelationshipLocation): string {
  return JSON.stringify([document, scope, location.path, location.line, location.column ?? null]);
}
function identityIndex(identities: readonly StableAriaNodeIdentity[]): Map<string, string> {
  if (!Array.isArray(identities) || identities.length > 20_000)
    throw new Error('invalid identity map');
  const byLocation = new Map<string, string>();
  const stableIds = new Set<string>();
  for (const entry of identities) {
    if (
      !entry ||
      !validLabel(entry.stableId) ||
      !validLabel(entry.document) ||
      !validLabel(entry.treeScope)
    )
      throw new Error('invalid identity map');
    const key = locationKey(entry.document, entry.treeScope, entry.location);
    if (byLocation.has(key) || stableIds.has(entry.stableId))
      throw new Error('invalid identity map');
    byLocation.set(key, entry.stableId);
    stableIds.add(entry.stableId);
  }
  return byLocation;
}
function documentIndex(input: AriaRelationshipInput): Map<string, AriaRelationshipDocument> {
  return new Map(input.documents.map((document) => [document.id, document]));
}
function targetLocation(
  input: AriaRelationshipInput,
  result: ReturnType<typeof inspectAriaRelationshipTargets>['results'][number],
  identities: Map<string, string>,
): { readonly stableId: string; readonly location: AriaRelationshipLocation } | undefined {
  const doc = input.documents.find(({ id }) => id === result.document);
  const matches =
    doc?.nodes.filter((node) => node.treeScope === result.treeScope && node.id === result.token) ??
    [];
  if (matches.length !== 1) return undefined;
  const target = matches[0]!;
  const stableId = identities.get(locationKey(result.document, result.treeScope, target.location));
  return stableId ? { stableId, location: target.location } : undefined;
}

/** Compares retained ARIA IDREF tokens using only caller supplied node identities and snapshots. */
export function compareAriaReferenceTargetReuse(input: AriaReferenceTargetReuseInput): {
  readonly results: readonly AriaReferenceTargetReuseResult[];
  readonly observations: readonly AriaReferenceTargetReuseObservation[];
} {
  if (!input?.stableNodeIdentities) throw new Error('invalid normalized input');
  const beforeInspection = inspectAriaRelationshipTargets(input.before);
  const afterInspection = inspectAriaRelationshipTargets(input.after);
  const beforeIdentities = identityIndex(input.stableNodeIdentities.before);
  const afterIdentities = identityIndex(input.stableNodeIdentities.after);
  const beforeDocs = documentIndex(input.before);
  const afterDocs = documentIndex(input.after);
  const beforeRefs = new Map<string, (typeof beforeInspection.results)[number]>();
  const beforeReferences = beforeInspection.results;
  const beforeByLocation = new Map<string, (typeof beforeInspection.results)[number]>();
  for (const ref of beforeInspection.results) {
    beforeByLocation.set(
      JSON.stringify([
        ref.document,
        ref.treeScope,
        ref.location.path,
        ref.location.line,
        ref.location.column ?? null,
        ref.attribute,
        ref.token,
      ]),
      ref,
    );
    const sourceId = beforeIdentities.get(locationKey(ref.document, ref.treeScope, ref.location));
    if (sourceId)
      beforeRefs.set(
        JSON.stringify([sourceId, ref.document, ref.treeScope, ref.attribute, ref.token]),
        ref,
      );
  }
  const results: AriaReferenceTargetReuseResult[] = [];
  const observations: AriaReferenceTargetReuseObservation[] = [];
  const matchedBeforeReferences = new Set<(typeof beforeReferences)[number]>();
  // Reserve identity matches before considering uncertain fallbacks, regardless of input order.
  const reservedBeforeReferences = new Set(
    afterInspection.results.flatMap((ref) => {
      const sourceId = afterIdentities.get(locationKey(ref.document, ref.treeScope, ref.location));
      const match =
        sourceId &&
        beforeRefs.get(
          JSON.stringify([sourceId, ref.document, ref.treeScope, ref.attribute, ref.token]),
        );
      return match ? [match] : [];
    }),
  );
  for (const afterRef of afterInspection.results) {
    const sourceId = afterIdentities.get(
      locationKey(afterRef.document, afterRef.treeScope, afterRef.location),
    );
    const key = sourceId
      ? JSON.stringify([
          sourceId,
          afterRef.document,
          afterRef.treeScope,
          afterRef.attribute,
          afterRef.token,
        ])
      : '';
    let beforeRef = sourceId ? beforeRefs.get(key) : undefined;
    let missingSourceIdentity = false;
    if (!beforeRef) {
      beforeRef = beforeByLocation.get(
        JSON.stringify([
          afterRef.document,
          afterRef.treeScope,
          afterRef.location.path,
          afterRef.location.line,
          afterRef.location.column ?? null,
          afterRef.attribute,
          afterRef.token,
        ]),
      );
      if (
        beforeRef &&
        (matchedBeforeReferences.has(beforeRef) || reservedBeforeReferences.has(beforeRef))
      ) {
        beforeRef = undefined;
      }
      if (beforeRef) {
        const beforeSourceId = beforeIdentities.get(
          locationKey(beforeRef.document, beforeRef.treeScope, beforeRef.location),
        );
        missingSourceIdentity = !sourceId || !beforeSourceId;
        if (!missingSourceIdentity) beforeRef = undefined;
      }
    }
    if (!beforeRef) {
      const unmappedCounterpart = beforeReferences.find((candidate) => {
        if (
          matchedBeforeReferences.has(candidate) ||
          reservedBeforeReferences.has(candidate) ||
          candidate.document !== afterRef.document ||
          candidate.treeScope !== afterRef.treeScope ||
          candidate.attribute !== afterRef.attribute ||
          candidate.token !== afterRef.token
        )
          return false;
        const candidateSourceId = beforeIdentities.get(
          locationKey(candidate.document, candidate.treeScope, candidate.location),
        );
        return !sourceId || !candidateSourceId;
      });
      if (unmappedCounterpart) {
        matchedBeforeReferences.add(unmappedCounterpart);
        results.push({
          document: afterRef.document,
          treeScope: afterRef.treeScope,
          attribute: afterRef.attribute,
          token: afterRef.token,
          referencing: { before: unmappedCounterpart.location, after: afterRef.location },
          status: 'uncertain',
        });
      } else {
        const beforeDoc = beforeDocs.get(afterRef.document);
        if (beforeDoc && (!beforeDoc.complete || beforeDoc.dynamicContent)) {
          results.push({
            document: afterRef.document,
            treeScope: afterRef.treeScope,
            attribute: afterRef.attribute,
            token: afterRef.token,
            referencing: { after: afterRef.location },
            status: 'uncertain',
          });
        }
      }
      continue;
    }
    matchedBeforeReferences.add(beforeRef);
    if (sourceId) beforeRefs.delete(key);
    const base = {
      document: afterRef.document,
      treeScope: afterRef.treeScope,
      attribute: afterRef.attribute,
      token: afterRef.token,
      referencing: { before: beforeRef.location, after: afterRef.location },
    } as const;
    const beforeDoc = beforeDocs.get(beforeRef.document);
    const afterDoc = afterDocs.get(afterRef.document);
    const beforeTarget = targetLocation(input.before, beforeRef, beforeIdentities);
    const afterTarget = targetLocation(input.after, afterRef, afterIdentities);
    const certain =
      !missingSourceIdentity &&
      beforeRef.status === 'resolved' &&
      afterRef.status === 'resolved' &&
      beforeDoc?.complete &&
      !beforeDoc.dynamicContent &&
      afterDoc?.complete &&
      !afterDoc.dynamicContent &&
      beforeTarget &&
      afterTarget;
    if (!certain) {
      results.push({ ...base, status: 'uncertain' });
      continue;
    }
    if (beforeTarget.stableId === afterTarget.stableId) {
      results.push({ ...base, status: 'unchanged' });
      continue;
    }
    const observation: AriaReferenceTargetReuseObservation = {
      ...base,
      status: 'changed',
      target: { before: beforeTarget.location, after: afterTarget.location },
    };
    results.push(observation);
    observations.push(observation);
  }
  for (const beforeRef of beforeReferences) {
    if (matchedBeforeReferences.has(beforeRef)) continue;
    const afterDoc = afterDocs.get(beforeRef.document);
    if (!afterDoc || (afterDoc.complete && !afterDoc.dynamicContent)) continue;
    results.push({
      document: beforeRef.document,
      treeScope: beforeRef.treeScope,
      attribute: beforeRef.attribute,
      token: beforeRef.token,
      referencing: { before: beforeRef.location },
      status: 'uncertain',
    });
  }
  return { results, observations };
}
