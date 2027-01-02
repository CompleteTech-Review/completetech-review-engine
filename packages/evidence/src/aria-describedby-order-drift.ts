import {
  ARIA_RELATIONSHIP_TARGETS_VERSION,
  inspectAriaRelationshipTargets,
  type AriaRelationshipDocument,
  type AriaRelationshipLocation,
  type AriaRelationshipNode,
} from './aria-relationship-targets.js';

export const ARIA_DESCRIBEDBY_ORDER_DRIFT_VERSION = '1.0.0';

export interface AriaDescribedbyOrderNode extends AriaRelationshipNode {
  /** Stable within a document and tree scope, required for explicit aria-describedby. */
  readonly sourceId?: string;
}

export interface AriaDescribedbyOrderDocument extends AriaRelationshipDocument {
  readonly nodes: readonly AriaDescribedbyOrderNode[];
}

interface Revision {
  readonly documents: readonly AriaDescribedbyOrderDocument[];
}

export interface AriaDescribedbyOrderDriftInput {
  readonly before: Revision;
  readonly after: Revision;
}

interface Owner {
  readonly document: string;
  readonly treeScope: string;
  readonly sourceId: string;
}

interface Target {
  readonly id: string;
  readonly location: AriaRelationshipLocation;
}

interface Witness {
  readonly location: AriaRelationshipLocation;
  readonly targets: readonly Target[];
}

export interface AriaDescribedbyOrderDriftFinding extends Owner {
  /** One-based position in the IDREF list. */
  readonly firstChangedPosition: number;
  readonly before: Witness;
  readonly after: Witness;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaDescribedbyOrderDriftReport {
  readonly validatorVersion: typeof ARIA_DESCRIBEDBY_ORDER_DRIFT_VERSION;
  readonly relationshipValidatorVersion: typeof ARIA_RELATIONSHIP_TARGETS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly findings: readonly AriaDescribedbyOrderDriftFinding[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function key(document: string, treeScope: string, id: string): string {
  return JSON.stringify([document, treeScope, id]);
}

function copyLocation({ path, line, column }: AriaRelationshipLocation): AriaRelationshipLocation {
  return { path, line, ...(column === undefined ? {} : { column }) };
}

function validateSourceId(value: string): void {
  if (typeof value !== 'string' || !value.length || value.length > 512) invalid();
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) invalid();
  }
}

function indexRevision(revision: Revision): Map<string, { owner: Owner; witness: Witness }> {
  if (!revision || typeof revision !== 'object' || Array.isArray(revision)) invalid();
  const { results } = inspectAriaRelationshipTargets(revision);
  // Resolution is shared by every owner of an ID in the same document and scope.
  const resolved = new Set<string>();
  for (const result of results) {
    if (result.attribute === 'aria-describedby' && result.status === 'resolved')
      resolved.add(key(result.document, result.treeScope, result.token));
  }

  const owners = new Map<string, { owner: Owner; witness: Witness }>();
  const seen = new Set<string>();
  let characters = 0;
  for (const document of revision.documents) {
    const locations = new Map<string, AriaRelationshipLocation>();
    for (const node of document.nodes) {
      if (node.sourceId !== undefined) validateSourceId(node.sourceId);
      // Extend the relationship inspector's per-node budget to include stable identities.
      characters +=
        document.id.length +
        node.treeScope.length +
        node.location.path.length +
        (node.id?.length ?? 0) +
        (node.ariaLabelledby?.length ?? 0) +
        (node.ariaDescribedby?.length ?? 0) +
        (node.sourceId?.length ?? 0);
      if (characters > 1_000_000) invalid();
      if (node.id !== undefined) {
        const targetKey = key(document.id, node.treeScope, node.id);
        if (resolved.has(targetKey)) locations.set(targetKey, copyLocation(node.location));
      }
    }

    for (const { treeScope, sourceId, ariaDescribedby, location } of document.nodes) {
      if (sourceId === undefined) {
        if (ariaDescribedby !== undefined) invalid();
        continue;
      }
      const ownerKey = key(document.id, treeScope, sourceId);
      if (seen.has(ownerKey)) invalid();
      seen.add(ownerKey);
      if (!document.complete || document.dynamicContent || ariaDescribedby === undefined) continue;

      const ids = ariaDescribedby.split(/[\t\n\f\r ]+/).filter(Boolean);
      if (ids.length < 2 || new Set(ids).size !== ids.length) continue;
      const targets: Target[] = [];
      for (const id of ids) {
        const target = locations.get(key(document.id, treeScope, id));
        if (!target) break;
        targets.push({ id, location: target });
      }
      if (targets.length === ids.length) {
        owners.set(ownerKey, {
          owner: { document: document.id, treeScope, sourceId },
          witness: { location: copyLocation(location), targets },
        });
      }
    }
  }
  return owners;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Report only pure reorders of uniquely resolved, explicit description references. */
export function compareAriaDescribedbyOrderDrift(
  input: AriaDescribedbyOrderDriftInput,
): AriaDescribedbyOrderDriftReport {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  const previous = indexRevision(input.before);
  const current = indexRevision(input.after);
  const findings: AriaDescribedbyOrderDriftFinding[] = [];

  for (const [ownerKey, { owner, witness: before }] of previous) {
    const after = current.get(ownerKey)?.witness;
    if (!after || before.targets.length !== after.targets.length) continue;
    const members = new Set(before.targets.map((target) => target.id));
    if (!after.targets.every((target) => members.has(target.id))) continue;
    const index = before.targets.findIndex((target, i) => target.id !== after.targets[i]?.id);
    if (index === -1) continue;
    findings.push({
      ...owner,
      firstChangedPosition: index + 1,
      before,
      after,
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }

  findings.sort(
    (a, b) =>
      compareText(a.document, b.document) ||
      compareText(a.treeScope, b.treeScope) ||
      compareText(a.sourceId, b.sourceId),
  );
  return {
    validatorVersion: ARIA_DESCRIBEDBY_ORDER_DRIFT_VERSION,
    relationshipValidatorVersion: ARIA_RELATIONSHIP_TARGETS_VERSION,
    evidenceCeiling: 'static_tool',
    findings,
  };
}
