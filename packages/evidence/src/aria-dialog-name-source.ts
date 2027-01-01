import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import type {
  AriaExecutionProvenance,
  AriaObservation,
  AriaRuleMapping,
} from './aria-rule-evidence.js';
import {
  inspectAriaRelationshipTargets,
  type AriaRelationshipDocument,
} from './aria-relationship-targets.js';

/** Versioned static evidence for accessible names on statically identified dialogs. */
export const ARIA_DIALOG_NAME_SOURCE_VERSION = '1.0.0';
const RULE = 'dialog-name';
const MAX_ITEMS = 20_000;
type RelationshipStatus = 'resolved' | 'missing' | 'duplicate' | 'unknown';

type NameStatus = 'resolved' | 'empty' | 'indeterminate' | 'unavailable' | 'unsupported';
interface DialogNode {
  readonly key: string;
  readonly location: { readonly path: string; readonly line: number; readonly column?: number };
  readonly treeScope: string;
  readonly role: string;
  readonly id?: string;
  readonly ariaLabel?: string;
  readonly ariaLabelledby?: string;
  readonly ariaDescribedby?: string;
  readonly computedName?: NameStatus;
}
interface DialogDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly DialogNode[];
}
export interface AriaDialogNameSnapshot {
  readonly documents: readonly DialogDocument[];
}

/** Compares caller-normalized snapshots and maps only confirmed dialog name regressions. */
export function inspectAriaDialogNameSource(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  before: AriaDialogNameSnapshot,
  after: AriaDialogNameSnapshot,
): {
  readonly validatorVersion: typeof ARIA_DIALOG_NAME_SOURCE_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly inconclusive: number;
} {
  if (
    !before ||
    !after ||
    !Array.isArray(before.documents) ||
    !Array.isArray(after.documents) ||
    before.documents.length > 200 ||
    after.documents.length > 200
  )
    throw new Error('invalid normalized input');
  const validate = (snapshot: AriaDialogNameSnapshot) => {
    let count = 0;
    for (const document of snapshot.documents) {
      if (!document || !Array.isArray(document.nodes)) throw new Error('invalid normalized input');
      count += document.nodes.length;
      if (count > MAX_ITEMS) throw new Error('invalid normalized input');
      const keys = new Set<string>();
      for (const node of document.nodes) {
        if (
          !node ||
          typeof node.key !== 'string' ||
          node.key.length < 1 ||
          node.key.length > 512 ||
          typeof node.role !== 'string' ||
          node.role.length > 512 ||
          (node.ariaLabel !== undefined &&
            (typeof node.ariaLabel !== 'string' || node.ariaLabel.length > 512)) ||
          (node.computedName !== undefined &&
            !['resolved', 'empty', 'indeterminate', 'unavailable', 'unsupported'].includes(
              node.computedName,
            ))
        )
          throw new Error('invalid normalized input');
        if (keys.has(node.key)) throw new Error('invalid normalized input');
        keys.add(node.key);
      }
    }
    // Reuse the established bounded IDREF validation and per-document/tree-scope resolution.
    return inspectAriaRelationshipTargets({
      documents: snapshot.documents as readonly AriaRelationshipDocument[],
    });
  };
  const previousRelationships = validate(before);
  const currentRelationships = validate(after);
  const previous = new Map<
    string,
    { readonly node: DialogNode; readonly document: DialogDocument }
  >();
  for (const document of before.documents)
    for (const node of document.nodes) {
      if (node.role === 'dialog' || node.role === 'alertdialog')
        previous.set(JSON.stringify([document.id, node.key]), { node, document });
    }
  const observations: AriaObservation[] = [];
  const relationshipStatus = (
    results: typeof currentRelationships.results,
    document: string,
    treeScope: string,
    token: string,
  ): RelationshipStatus =>
    results.find(
      (item) =>
        item.document === document &&
        item.treeScope === treeScope &&
        item.attribute === 'aria-labelledby' &&
        item.token === token,
    )?.status ?? 'unknown';
  let inconclusive = 0;
  for (const document of after.documents)
    for (const node of document.nodes) {
      if (node.role !== 'dialog' && node.role !== 'alertdialog') continue;
      const prior = previous.get(JSON.stringify([document.id, node.key]));
      const reference = node.ariaLabelledby;
      const hasExplicitLabel =
        typeof node.ariaLabel === 'string' && node.ariaLabel.trim().length > 0;
      if (node.computedName === 'empty' && !hasExplicitLabel) {
        observations.push({ rule: RULE, location: node.location });
        continue;
      }
      if (node.computedName === 'resolved') continue;
      if (
        node.computedName === 'indeterminate' ||
        node.computedName === 'unavailable' ||
        node.computedName === 'unsupported'
      ) {
        inconclusive++;
        continue;
      }
      if (!reference || hasExplicitLabel) continue;
      const statuses = reference
        .split(/[\t\n\f\r ]+/)
        .filter(Boolean)
        .map((token: string): RelationshipStatus =>
          relationshipStatus(currentRelationships.results, document.id, node.treeScope, token),
        );
      if (statuses.some((status: RelationshipStatus) => status === 'unknown')) {
        inconclusive++;
        continue;
      }
      if (!prior) continue;
      const priorTokens = (prior.node.ariaLabelledby ?? '').split(/[\t\n\f\r ]+/).filter(Boolean);
      const priorNamed =
        prior.node.computedName === 'resolved' ||
        Boolean(prior.node.ariaLabel?.trim()) ||
        (priorTokens.length > 0 &&
          priorTokens.every(
            (token) =>
              relationshipStatus(
                previousRelationships.results,
                prior.document.id,
                prior.node.treeScope,
                token,
              ) === 'resolved',
          ));
      if (!priorNamed) continue;
      if (
        statuses.some(
          (status: RelationshipStatus) => status === 'missing' || status === 'duplicate',
        )
      )
        observations.push({ rule: RULE, location: node.location });
    }
  const mapped = mapAriaRuleEvidence(provenance, mappings, observations);
  return {
    validatorVersion: ARIA_DIALOG_NAME_SOURCE_VERSION,
    mappingVersion: mapped.mappingVersion,
    diagnostics: mapped.diagnostics,
    inconclusive,
  };
}
