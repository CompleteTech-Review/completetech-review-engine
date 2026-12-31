import {
  inspectAriaRelationshipTargets,
  type AriaRelationshipDocument,
  type AriaRelationshipInput,
  type AriaRelationshipLocation,
} from './aria-relationship-targets.js';

export const ARIA_LABEL_TARGET_TEXT_LOSS_VERSION = '1.0.0';
const LIMIT = 20_000;

export interface AriaLabelTargetTextObservation {
  readonly document: string;
  readonly treeScope: string;
  readonly id: string;
  readonly location: AriaRelationshipLocation;
  readonly textAlternative: 'nonempty' | 'empty' | 'unknown';
}

export interface AriaLabelTargetTextSnapshot {
  readonly relationships: AriaRelationshipInput;
  readonly targets: readonly AriaLabelTargetTextObservation[];
}

export interface AriaLabelTargetTextLossInput {
  readonly before: AriaLabelTargetTextSnapshot;
  readonly after: AriaLabelTargetTextSnapshot;
}

export interface AriaLabelTargetTextLossFinding {
  readonly status: 'text_alternative_lost';
  readonly owner: {
    readonly document: string;
    readonly treeScope: string;
    readonly location: AriaRelationshipLocation;
  };
  readonly referenceIds: readonly string[];
  readonly beforeTargets: readonly AriaRelationshipLocation[];
  readonly afterTargets: readonly AriaRelationshipLocation[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaLabelTargetTextLossUncertainty {
  readonly reason:
    'dynamic_document' | 'reference_unresolved' | 'text_unavailable' | 'owner_not_retained';
  readonly document: string;
  readonly treeScope: string;
  readonly location: AriaRelationshipLocation;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function key(...parts: string[]): string {
  return JSON.stringify(parts);
}

function sameLocation(a: AriaRelationshipLocation, b: AriaRelationshipLocation): boolean {
  return a.path === b.path && a.line === b.line && (a.column ?? null) === (b.column ?? null);
}

function validateSnapshot(snapshot: AriaLabelTargetTextSnapshot): void {
  if (!snapshot || !Array.isArray(snapshot.targets) || snapshot.targets.length > LIMIT) invalid();
  const docs = new Map(snapshot.relationships?.documents?.map((doc) => [doc.id, doc]) ?? []);
  const seen = new Set<string>();
  for (const target of snapshot.targets) {
    if (
      !target ||
      typeof target.document !== 'string' ||
      typeof target.treeScope !== 'string' ||
      typeof target.id !== 'string' ||
      !['nonempty', 'empty', 'unknown'].includes(target.textAlternative) ||
      !target.location ||
      !Number.isSafeInteger(target.location.line) ||
      target.location.line < 1 ||
      typeof target.location.path !== 'string' ||
      target.location.path.length === 0
    )
      invalid();
    const doc = docs.get(target.document);
    if (
      !doc ||
      !doc.nodes.some(
        (node) =>
          node.treeScope === target.treeScope &&
          node.id === target.id &&
          sameLocation(node.location, target.location),
      )
    )
      invalid();
    const identity = key(target.document, target.treeScope, target.id);
    if (seen.has(identity)) invalid();
    seen.add(identity);
  }
}

function compareSnapshot(input: AriaLabelTargetTextLossInput): {
  readonly findings: readonly AriaLabelTargetTextLossFinding[];
  readonly uncertainties: readonly AriaLabelTargetTextLossUncertainty[];
} {
  if (!input) invalid();
  validateSnapshot(input.before);
  validateSnapshot(input.after);
  const afterDocs = new Map(input.after.relationships.documents.map((doc) => [doc.id, doc]));
  const beforeRelationships = inspectAriaRelationshipTargets(input.before.relationships);
  const afterRelationships = inspectAriaRelationshipTargets(input.after.relationships);
  const findings: AriaLabelTargetTextLossFinding[] = [];
  const uncertainties: AriaLabelTargetTextLossUncertainty[] = [];
  const beforeTargets = new Map(
    input.before.targets.map((target) => [
      key(target.document, target.treeScope, target.id),
      target,
    ]),
  );
  const afterTargets = new Map(
    input.after.targets.map((target) => [
      key(target.document, target.treeScope, target.id),
      target,
    ]),
  );
  const afterOwners = new Map<
    string,
    { doc: AriaRelationshipDocument; node: AriaRelationshipDocument['nodes'][number] }[]
  >();
  for (const doc of input.after.relationships.documents)
    for (const node of doc.nodes)
      if (node.ariaLabelledby !== undefined) {
        const identity = key(
          doc.id,
          node.treeScope,
          node.location.path,
          String(node.location.line),
          String(node.location.column ?? ''),
          node.ariaLabelledby,
        );
        const owners = afterOwners.get(identity) ?? [];
        owners.push({ doc, node });
        afterOwners.set(identity, owners);
      }

  for (const doc of input.before.relationships.documents) {
    for (const node of doc.nodes) {
      if (node.ariaLabelledby === undefined) continue;
      const ownerKey = key(
        doc.id,
        node.treeScope,
        node.location.path,
        String(node.location.line),
        String(node.location.column ?? ''),
        node.ariaLabelledby,
      );
      const afterOwner = afterOwners.get(ownerKey)?.[0];
      if (!afterOwner) {
        uncertainties.push({
          reason: 'owner_not_retained',
          document: doc.id,
          treeScope: node.treeScope,
          location: node.location,
        });
        continue;
      }
      const afterDoc = afterDocs.get(doc.id)!;
      const owner = { document: doc.id, treeScope: node.treeScope, location: node.location };
      if (doc.dynamicContent || afterDoc.dynamicContent || !doc.complete || !afterDoc.complete) {
        uncertainties.push({ reason: 'dynamic_document', ...owner });
        continue;
      }
      const ids = [...new Set(node.ariaLabelledby.split(/[\t\n\f\r ]+/).filter(Boolean))];
      const belongsToOwner = (result: (typeof beforeRelationships.results)[number]) =>
        result.document === doc.id &&
        result.treeScope === node.treeScope &&
        result.attribute === 'aria-labelledby' &&
        sameLocation(result.location, node.location) &&
        ids.includes(result.token);
      const beforeResolved = beforeRelationships.results.filter(belongsToOwner);
      const afterResolved = afterRelationships.results.filter(
        (result) =>
          result.document === doc.id &&
          result.treeScope === node.treeScope &&
          result.attribute === 'aria-labelledby' &&
          sameLocation(result.location, afterOwner.node.location) &&
          ids.includes(result.token),
      );
      if (
        beforeResolved.some((result) => result.status !== 'resolved') ||
        afterResolved.some((result) => result.status !== 'resolved') ||
        ids.some((id) => !beforeResolved.some((result) => result.token === id)) ||
        ids.some((id) => !afterResolved.some((result) => result.token === id))
      ) {
        uncertainties.push({ reason: 'reference_unresolved', ...owner });
        continue;
      }
      const beforeContributors = ids.map((id) =>
        beforeTargets.get(key(doc.id, node.treeScope, id)),
      );
      const afterContributors = ids.map((id) => afterTargets.get(key(doc.id, node.treeScope, id)));
      if (beforeContributors.some((item) => !item) || afterContributors.some((item) => !item)) {
        uncertainties.push({ reason: 'text_unavailable', ...owner });
        continue;
      }
      if (
        beforeContributors.some((item) => item!.textAlternative === 'unknown') ||
        afterContributors.some((item) => item!.textAlternative === 'unknown')
      ) {
        uncertainties.push({ reason: 'text_unavailable', ...owner });
        continue;
      }
      if (
        beforeContributors.some((item) => item!.textAlternative === 'nonempty') &&
        afterContributors.every((item) => item!.textAlternative === 'empty')
      ) {
        findings.push({
          status: 'text_alternative_lost',
          owner,
          referenceIds: ids,
          beforeTargets: beforeContributors.map((item) => item!.location),
          afterTargets: afterContributors.map((item) => item!.location),
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
      }
    }
  }
  return { findings, uncertainties };
}

/** Compare caller-supplied target text observations for unchanged labelledby owners. */
export function compareAriaLabelTargetTextLoss(input: AriaLabelTargetTextLossInput): {
  readonly validatorVersion: typeof ARIA_LABEL_TARGET_TEXT_LOSS_VERSION;
  readonly findings: readonly AriaLabelTargetTextLossFinding[];
  readonly uncertainties: readonly AriaLabelTargetTextLossUncertainty[];
  readonly evidenceCeiling: 'static_tool';
} {
  const result = compareSnapshot(input);
  return {
    validatorVersion: ARIA_LABEL_TARGET_TEXT_LOSS_VERSION,
    ...result,
    evidenceCeiling: 'static_tool',
  };
}
