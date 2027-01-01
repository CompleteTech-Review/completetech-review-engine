import { indexChangedLines, matchChange, type ChangedFile } from './changed-lines.js';
import {
  inspectAriaRelationshipTargets,
  type AriaRelationshipInput,
  type AriaRelationshipLocation,
} from './aria-relationship-targets.js';
import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';

/** Compares caller-normalized label contributions without computing browser names. */
export const ARIA_LABEL_EMBEDDED_CONTROL_VERSION = '1.0.0';
const RULE = 'aria/embedded-control-value-loss';

export interface AriaLabelEmbeddedOwner {
  readonly documentId: string;
  readonly treeScope: string;
  readonly sourceId: string;
  readonly location: AriaRelationshipLocation;
  readonly ariaLabelledby: string;
}
export type AriaLabelContribution =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: 'textbox' | 'selected-option';
      readonly controlId: string;
      readonly valueSource: 'static' | 'dynamic' | 'unknown';
      readonly value: string | null;
    };
export interface AriaLabelEmbeddedTarget {
  readonly documentId: string;
  readonly treeScope: string;
  readonly id: string;
  readonly location: AriaRelationshipLocation;
  readonly contributions: readonly AriaLabelContribution[];
}
export interface AriaLabelEmbeddedSnapshot {
  readonly relationships: AriaRelationshipInput;
  readonly owners: readonly AriaLabelEmbeddedOwner[];
  readonly labels: readonly AriaLabelEmbeddedTarget[];
}
export interface AriaLabelEmbeddedInput {
  readonly before: AriaLabelEmbeddedSnapshot;
  readonly after: AriaLabelEmbeddedSnapshot;
  readonly changedLines: readonly ChangedFile[];
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
}
export interface AriaLabelEmbeddedFinding {
  readonly status: 'embedded_value_lost';
  readonly owner: AriaLabelEmbeddedOwner;
  readonly referenceIds: readonly string[];
  readonly controlId: string;
  readonly controlKind: 'textbox' | 'selected-option';
  readonly changeMatch: 'changed_line';
  readonly mapping: 'mapped' | 'unmapped';
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}
export interface AriaLabelEmbeddedUncertainty {
  readonly reason:
    'dynamic_observation' | 'reference_unresolved' | 'ambiguous_owner' | 'contribution_unavailable';
  readonly documentId: string;
  readonly sourceId: string;
  readonly location: AriaRelationshipLocation;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function key(...parts: string[]): string {
  return JSON.stringify(parts);
}
function tokens(value: string): string[] {
  return value.split(/[\t\n\f\r ]+/u).filter(Boolean);
}
function validate(snapshot: AriaLabelEmbeddedSnapshot): void {
  if (!snapshot || !Array.isArray(snapshot.owners) || !Array.isArray(snapshot.labels)) invalid();
  const ownerIds = new Set<string>();
  for (const owner of snapshot.owners) {
    if (
      !owner ||
      !owner.documentId ||
      !owner.treeScope ||
      !owner.sourceId ||
      !owner.ariaLabelledby ||
      !owner.location ||
      !Number.isSafeInteger(owner.location.line)
    )
      invalid();
    const id = key(owner.documentId, owner.sourceId);
    if (ownerIds.has(id)) invalid();
    ownerIds.add(id);
  }
  const targetIds = new Set<string>();
  for (const target of snapshot.labels) {
    if (
      !target ||
      !target.documentId ||
      !target.treeScope ||
      !target.id ||
      !Array.isArray(target.contributions)
    )
      invalid();
    const id = key(target.documentId, target.treeScope, target.id);
    if (targetIds.has(id)) invalid();
    targetIds.add(id);
    for (const contribution of target.contributions) {
      if (!contribution) invalid();
      if (contribution.kind === 'text') {
        if (typeof contribution.text !== 'string') invalid();
      } else if (
        (contribution.kind !== 'textbox' && contribution.kind !== 'selected-option') ||
        !contribution.controlId ||
        !['static', 'dynamic', 'unknown'].includes(contribution.valueSource) ||
        (contribution.value !== null && typeof contribution.value !== 'string')
      )
        invalid();
    }
  }
}

/** Finds static losses on retained, uniquely owned labelledby references attributed to changed lines. */
export function compareAriaLabelEmbeddedControl(input: AriaLabelEmbeddedInput): {
  readonly validatorVersion: typeof ARIA_LABEL_EMBEDDED_CONTROL_VERSION;
  readonly findings: readonly AriaLabelEmbeddedFinding[];
  readonly uncertainties: readonly AriaLabelEmbeddedUncertainty[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (!input) invalid();
  validate(input.before);
  validate(input.after);
  const changed = indexChangedLines(input.changedLines);
  const beforeRefs = inspectAriaRelationshipTargets(input.before.relationships).results;
  const afterRefs = inspectAriaRelationshipTargets(input.after.relationships).results;
  const afterOwners = new Map<string, AriaLabelEmbeddedOwner[]>();
  for (const owner of input.after.owners) {
    const identity = key(owner.documentId, owner.treeScope, owner.sourceId);
    afterOwners.set(identity, [...(afterOwners.get(identity) ?? []), owner]);
  }
  const findings: AriaLabelEmbeddedFinding[] = [];
  const uncertainties: AriaLabelEmbeddedUncertainty[] = [];
  const observations: { rule: string; location: AriaRelationshipLocation }[] = [];
  const pending: {
    owner: AriaLabelEmbeddedOwner;
    referenceIds: string[];
    controlId: string;
    controlKind: 'textbox' | 'selected-option';
  }[] = [];
  for (const before of input.before.owners) {
    const owner = before;
    const uncertainty = (reason: AriaLabelEmbeddedUncertainty['reason']) =>
      uncertainties.push({
        reason,
        documentId: owner.documentId,
        sourceId: owner.sourceId,
        location: owner.location,
      });
    const matches = afterOwners.get(key(owner.documentId, owner.treeScope, owner.sourceId)) ?? [];
    if (matches.length !== 1) {
      uncertainty(matches.length ? 'ambiguous_owner' : 'reference_unresolved');
      continue;
    }
    const after = matches[0]!;
    if (after.ariaLabelledby !== owner.ariaLabelledby) continue;
    const docs = [
      input.before.relationships.documents.find((doc) => doc.id === owner.documentId),
      input.after.relationships.documents.find((doc) => doc.id === owner.documentId),
    ];
    if (docs.some((doc) => !doc || doc.dynamicContent)) {
      uncertainty('dynamic_observation');
      continue;
    }
    const ids = [...new Set(tokens(owner.ariaLabelledby))];
    const refsResolve = (results: typeof beforeRefs, current: AriaLabelEmbeddedOwner) =>
      ids.every((id) =>
        results.some(
          (ref) =>
            ref.document === current.documentId &&
            ref.treeScope === current.treeScope &&
            ref.location.path === current.location.path &&
            ref.location.line === current.location.line &&
            ref.token === id &&
            ref.status === 'resolved',
        ),
      );
    if (!refsResolve(beforeRefs, owner) || !refsResolve(afterRefs, after)) {
      uncertainty('reference_unresolved');
      continue;
    }
    const beforeLabels = ids.map((id) =>
      input.before.labels.find(
        (label) =>
          label.documentId === owner.documentId &&
          label.treeScope === owner.treeScope &&
          label.id === id,
      ),
    );
    const afterLabels = ids.map((id) =>
      input.after.labels.find(
        (label) =>
          label.documentId === owner.documentId &&
          label.treeScope === owner.treeScope &&
          label.id === id,
      ),
    );
    if (beforeLabels.some((label) => !label) || afterLabels.some((label) => !label)) {
      uncertainty('contribution_unavailable');
      continue;
    }
    for (let i = 0; i < ids.length; i++) {
      const b = beforeLabels[i]!.contributions,
        a = afterLabels[i]!.contributions;
      const bControls = b.filter((part) => part.kind !== 'text');
      const aControls = a.filter((part) => part.kind !== 'text');
      if (
        bControls.length !== 1 ||
        aControls.length !== 1 ||
        bControls[0]!.kind !== aControls[0]!.kind ||
        bControls[0]!.controlId !== aControls[0]!.controlId
      )
        continue;
      const bc = bControls[0]!,
        ac = aControls[0]!;
      if (bc.valueSource !== 'static' || ac.valueSource !== 'static') {
        uncertainty('dynamic_observation');
        continue;
      }
      const beforeControlIndex = b.indexOf(bc);
      const afterControlIndex = a.indexOf(ac);
      const beforePrefix = b
        .slice(0, beforeControlIndex)
        .filter((part) => part.kind === 'text')
        .map((part) => part.text);
      const afterPrefix = a
        .slice(0, afterControlIndex)
        .filter((part) => part.kind === 'text')
        .map((part) => part.text);
      const beforeSuffix = b
        .slice(beforeControlIndex + 1)
        .filter((part) => part.kind === 'text')
        .map((part) => part.text);
      const afterSuffix = a
        .slice(afterControlIndex + 1)
        .filter((part) => part.kind === 'text')
        .map((part) => part.text);
      const hasLiteralOnBothSides = (parts: readonly AriaLabelContribution[], index: number) =>
        parts.slice(0, index).some((part) => part.kind === 'text' && part.text.trim().length > 0) &&
        parts.slice(index + 1).some((part) => part.kind === 'text' && part.text.trim().length > 0);
      if (
        !hasLiteralOnBothSides(b, beforeControlIndex) ||
        !hasLiteralOnBothSides(a, afterControlIndex) ||
        JSON.stringify(beforePrefix) !== JSON.stringify(afterPrefix) ||
        JSON.stringify(beforeSuffix) !== JSON.stringify(afterSuffix) ||
        !bc.value?.trim() ||
        ac.value?.trim()
      )
        continue;
      if (matchChange(changed, owner.location.path, owner.location.line) !== 'changed_line')
        continue;
      observations.push({ rule: RULE, location: owner.location });
      pending.push({ owner, referenceIds: ids, controlId: bc.controlId, controlKind: bc.kind });
    }
  }
  const mapped = mapAriaRuleEvidence(input.provenance, input.mappings, observations);
  for (let i = 0; i < pending.length; i++)
    findings.push({
      ...pending[i]!,
      status: 'embedded_value_lost',
      changeMatch: 'changed_line',
      mapping: mapped.diagnostics[i]!.mapping,
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  return {
    validatorVersion: ARIA_LABEL_EMBEDDED_CONTROL_VERSION,
    findings,
    uncertainties,
    evidenceCeiling: 'static_tool',
  };
}
