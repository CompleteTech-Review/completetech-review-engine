import {
  inspectAriaRelationshipTargets,
  type AriaRelationshipDocument,
  type AriaRelationshipLocation,
  type AriaRelationshipNode,
} from './aria-relationship-targets.js';

/** Offline comparison of stable dialog/title ownership in paired static inventories. */
export const ARIA_DIALOG_TITLE_RETARGET_VERSION = '1.0.0';

export interface AriaDialogTitleNode extends AriaRelationshipNode {
  /** Stable identity for a dialog or a title node across the paired observations. */
  readonly sourceId?: string;
}

export interface AriaDialogTitleDocument extends Omit<AriaRelationshipDocument, 'nodes'> {
  readonly nodes: readonly AriaDialogTitleNode[];
}

export interface AriaDialogTitleObservation {
  readonly dialogId: string;
  readonly document: string;
  readonly treeScope: string;
  readonly location: AriaRelationshipLocation;
  readonly ariaLabelledby: string;
  /** Exactly one explicit title reference and no other accessible-name source. */
  readonly nameSource: 'explicit_title_only' | 'mixed_or_shared';
}

export interface AriaDialogTitleRevision {
  readonly documents: readonly AriaDialogTitleDocument[];
  readonly dialogs: readonly AriaDialogTitleObservation[];
  readonly titles: readonly {
    readonly titleId: string;
    readonly document: string;
    readonly treeScope: string;
    readonly id: string;
    readonly ownerDialogId: string;
    readonly location: AriaRelationshipLocation;
    readonly text: 'nonempty' | 'empty' | 'unknown';
  }[];
}

export interface AriaDialogTitleRetargetInput {
  readonly before: AriaDialogTitleRevision;
  readonly after: AriaDialogTitleRevision;
}

export interface AriaDialogTitleRetargetFinding {
  readonly status: 'title_retargeted';
  readonly dialogId: string;
  readonly beforeTitleId: string;
  readonly afterTitleId: string;
  readonly beforeDialog: AriaRelationshipLocation;
  readonly afterDialog: AriaRelationshipLocation;
  readonly beforeTitle: AriaRelationshipLocation;
  readonly afterTitle: AriaRelationshipLocation;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaDialogTitleRetargetUncertainty {
  readonly dialogId: string;
  readonly reason:
    | 'owner_not_retained'
    | 'dynamic_document'
    | 'incomplete_document'
    | 'mixed_or_shared_name'
    | 'reference_unresolved'
    | 'title_ownership_unproven'
    | 'title_text_unavailable'
    | 'previous_association_not_unambiguous';
}

const LIMIT = 20_000;
const sameLocation = (a: AriaRelationshipLocation, b: AriaRelationshipLocation) =>
  a.path === b.path && a.line === b.line && (a.column ?? null) === (b.column ?? null);

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validate(revision: AriaDialogTitleRevision): void {
  if (!revision || !Array.isArray(revision.dialogs) || !Array.isArray(revision.titles)) invalid();
  inspectAriaRelationshipTargets({ documents: revision.documents });
  if (revision.dialogs.length > LIMIT || revision.titles.length > LIMIT) invalid();
  const docIds = new Set(revision.documents.map((doc) => doc.id));
  const dialogIds = new Set<string>();
  for (const dialog of revision.dialogs) {
    if (
      !dialog ||
      !dialog.dialogId ||
      !docIds.has(dialog.document) ||
      !['explicit_title_only', 'mixed_or_shared'].includes(dialog.nameSource) ||
      !dialog.location ||
      !Number.isSafeInteger(dialog.location.line)
    )
      invalid();
    const node = revision.documents
      .find((doc) => doc.id === dialog.document)
      ?.nodes.find(
        (n) =>
          n.treeScope === dialog.treeScope &&
          n.sourceId === dialog.dialogId &&
          sameLocation(n.location, dialog.location) &&
          n.ariaLabelledby === dialog.ariaLabelledby,
      );
    if (!node || dialogIds.has(dialog.dialogId)) invalid();
    dialogIds.add(dialog.dialogId);
  }
  const titleIds = new Set<string>();
  for (const title of revision.titles) {
    if (
      !title ||
      !title.titleId ||
      !title.id ||
      !dialogIds.has(title.ownerDialogId) ||
      !docIds.has(title.document) ||
      !['nonempty', 'empty', 'unknown'].includes(title.text) ||
      !title.location ||
      !Number.isSafeInteger(title.location.line)
    )
      invalid();
    const node = revision.documents
      .find((doc) => doc.id === title.document)
      ?.nodes.find(
        (n) =>
          n.treeScope === title.treeScope &&
          n.id === title.id &&
          n.sourceId === title.titleId &&
          sameLocation(n.location, title.location),
      );
    if (!node || titleIds.has(title.titleId)) invalid();
    titleIds.add(title.titleId);
  }
}

function explicitTarget(dialog: AriaDialogTitleObservation): string | undefined {
  const tokens = dialog.ariaLabelledby.split(/[\t\n\f\r ]+/).filter(Boolean);
  return tokens.length === 1 ? tokens[0] : undefined;
}

/** Compares title ownership only; it does not compute accessible names or execute a browser. */
export function detectAriaDialogTitleRetarget(input: AriaDialogTitleRetargetInput): {
  readonly validatorVersion: typeof ARIA_DIALOG_TITLE_RETARGET_VERSION;
  readonly relationshipValidatorVersion: string;
  readonly mappingVersion: 'none';
  readonly findings: readonly AriaDialogTitleRetargetFinding[];
  readonly uncertainties: readonly AriaDialogTitleRetargetUncertainty[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (!input) invalid();
  validate(input.before);
  validate(input.after);
  const findings: AriaDialogTitleRetargetFinding[] = [];
  const uncertainties: AriaDialogTitleRetargetUncertainty[] = [];
  const beforeChecks = inspectAriaRelationshipTargets({
    documents: input.before.documents,
  }).results;
  const afterChecks = inspectAriaRelationshipTargets({ documents: input.after.documents }).results;
  const afterById = new Map(input.after.dialogs.map((dialog) => [dialog.dialogId, dialog]));

  for (const before of input.before.dialogs) {
    const uncertain = (reason: AriaDialogTitleRetargetUncertainty['reason']) =>
      uncertainties.push({ dialogId: before.dialogId, reason });
    const after = afterById.get(before.dialogId);
    if (!after) {
      uncertain('owner_not_retained');
      continue;
    }
    const beforeDoc = input.before.documents.find((doc) => doc.id === before.document)!;
    const afterDoc = input.after.documents.find((doc) => doc.id === after.document);
    if (!afterDoc) {
      uncertain('owner_not_retained');
      continue;
    }
    if (beforeDoc.dynamicContent || afterDoc.dynamicContent) {
      uncertain('dynamic_document');
      continue;
    }
    if (!beforeDoc.complete || !afterDoc.complete) {
      uncertain('incomplete_document');
      continue;
    }
    if (before.nameSource !== 'explicit_title_only' || after.nameSource !== 'explicit_title_only') {
      uncertain('mixed_or_shared_name');
      continue;
    }
    const beforeId = explicitTarget(before);
    const afterId = explicitTarget(after);
    if (!beforeId || !afterId) {
      uncertain('mixed_or_shared_name');
      continue;
    }
    const resolved = (
      checks: typeof beforeChecks,
      dialog: AriaDialogTitleObservation,
      id: string,
    ) =>
      checks.filter(
        (item) =>
          item.document === dialog.document &&
          item.treeScope === dialog.treeScope &&
          item.attribute === 'aria-labelledby' &&
          sameLocation(item.location, dialog.location) &&
          item.token === id,
      );
    const br = resolved(beforeChecks, before, beforeId);
    const ar = resolved(afterChecks, after, afterId);
    if (
      br.length !== 1 ||
      ar.length !== 1 ||
      br[0]?.status !== 'resolved' ||
      ar[0]?.status !== 'resolved'
    ) {
      uncertain('reference_unresolved');
      continue;
    }
    const bt = input.before.titles.filter(
      (title) =>
        title.document === before.document &&
        title.treeScope === before.treeScope &&
        title.id === beforeId,
    );
    const at = input.after.titles.filter(
      (title) =>
        title.document === after.document &&
        title.treeScope === after.treeScope &&
        title.id === afterId,
    );
    if (
      bt.length !== 1 ||
      at.length !== 1 ||
      bt[0]?.ownerDialogId !== before.dialogId ||
      at[0]?.ownerDialogId === undefined
    ) {
      uncertain('title_ownership_unproven');
      continue;
    }
    const beforeTitle = bt[0];
    const afterTitle = at[0];
    if (beforeTitle.text !== 'nonempty' || afterTitle.text !== 'nonempty') {
      uncertain('title_text_unavailable');
      continue;
    }
    if (afterTitle.ownerDialogId === before.dialogId) continue;
    const retainedTarget = input.after.titles.some(
      (title) =>
        title.titleId === beforeTitle.titleId &&
        title.ownerDialogId === before.dialogId &&
        title.text === 'nonempty',
    );
    if (!retainedTarget) {
      uncertain('title_ownership_unproven');
      continue;
    }
    findings.push({
      status: 'title_retargeted',
      dialogId: before.dialogId,
      beforeTitleId: beforeTitle.titleId,
      afterTitleId: afterTitle.titleId,
      beforeDialog: before.location,
      afterDialog: after.location,
      beforeTitle: beforeTitle.location,
      afterTitle: afterTitle.location,
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }
  return {
    validatorVersion: ARIA_DIALOG_TITLE_RETARGET_VERSION,
    relationshipValidatorVersion: '1.0.0',
    mappingVersion: 'none',
    findings,
    uncertainties,
    evidenceCeiling: 'static_tool',
  };
}
