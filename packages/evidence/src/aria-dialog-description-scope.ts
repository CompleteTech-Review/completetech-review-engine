import {
  inspectAriaRelationshipTargets,
  type AriaRelationshipDocument,
  type AriaRelationshipInput,
  type AriaRelationshipNode,
} from './aria-relationship-targets.js';

export const ARIA_DIALOG_DESCRIPTION_SCOPE_VERSION = '1.0.0';

export interface AriaDialogDescriptionNode extends AriaRelationshipNode {
  readonly role?: string;
  readonly ariaModal?: boolean;
  readonly parentId?: string;
  readonly inert?: boolean;
}
export interface AriaDialogDescriptionDocument extends Omit<AriaRelationshipDocument, 'nodes'> {
  readonly nodes: readonly AriaDialogDescriptionNode[];
}
export interface AriaDialogDescriptionSnapshot extends Omit<AriaRelationshipInput, 'documents'> {
  readonly documents: readonly AriaDialogDescriptionDocument[];
}
export interface AriaDialogDescriptionScopeInput {
  readonly before: AriaDialogDescriptionSnapshot;
  readonly after: AriaDialogDescriptionSnapshot;
}
export interface AriaDialogDescriptionScopeFinding {
  readonly code: 'dialog_description_moved_to_inert_background';
  readonly document: string;
  readonly treeScope: string;
  readonly dialogId: string;
  readonly targetId: string;
  readonly dialogLocation: AriaRelationshipNode['location'];
  readonly targetLocation: AriaRelationshipNode['location'];
  readonly formerContainmentPath: readonly string[];
  readonly advisory: true;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}
export interface AriaDialogDescriptionScopeUncertainty {
  readonly reason: 'owner_not_retained' | 'reference_unresolved' | 'ancestry_unresolved';
  readonly document: string;
  readonly treeScope: string;
  readonly dialogId: string;
  readonly targetId?: string;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const tokens = (value: string) => [...new Set(value.split(/[\t\n\f\r ]+/).filter(Boolean))];

interface Containment {
  readonly path: readonly string[];
  readonly insideDialog: boolean;
  readonly inInertBackground: boolean;
}

function containment(
  document: AriaDialogDescriptionDocument,
  scope: string,
  start: AriaDialogDescriptionNode,
  dialogId: string,
): Containment | undefined {
  const ids = new Map<string, AriaDialogDescriptionNode[]>();
  for (const node of document.nodes) {
    if (node.treeScope !== scope || node.id === undefined) continue;
    const matches = ids.get(node.id) ?? [];
    matches.push(node);
    ids.set(node.id, matches);
  }
  const path: string[] = [];
  const seen = new Set<AriaDialogDescriptionNode>();
  let current: AriaDialogDescriptionNode | undefined = start;
  let insideDialog = false;
  let inInertBackground = false;
  while (current) {
    if (seen.has(current) || current.id === undefined) return undefined;
    seen.add(current);
    path.push(current.id);
    if (current.id === dialogId) insideDialog = true;
    if (current.inert === true) inInertBackground = true;
    if (current.parentId === undefined) break;
    const parents = ids.get(current.parentId);
    if (!parents || parents.length !== 1) return undefined;
    current = parents[0];
  }
  return { path: path.reverse(), insideDialog, inInertBackground };
}

function validateSnapshot(snapshot: AriaDialogDescriptionSnapshot): void {
  if (!snapshot || !Array.isArray(snapshot.documents)) invalid();
  let extraCharacters = 0;
  for (const document of snapshot.documents) {
    if (!document || !Array.isArray(document.nodes)) invalid();
    for (const node of document.nodes) {
      if (
        (node.role !== undefined &&
          (typeof node.role !== 'string' || node.role.length === 0 || node.role.length > 512)) ||
        (node.ariaModal !== undefined && typeof node.ariaModal !== 'boolean') ||
        (node.inert !== undefined && typeof node.inert !== 'boolean') ||
        (node.parentId !== undefined &&
          (typeof node.parentId !== 'string' ||
            node.parentId.length === 0 ||
            node.parentId.length > 512))
      )
        invalid();
      extraCharacters += (node.role?.length ?? 0) + (node.parentId?.length ?? 0);
      if (extraCharacters > 1_000_000) invalid();
    }
  }
  inspectAriaRelationshipTargets(snapshot);
}

/** Compares explicit dialog descriptions and containment facts from bounded normalized snapshots. */
export function compareAriaDialogDescriptionScope(input: AriaDialogDescriptionScopeInput): {
  readonly validatorVersion: typeof ARIA_DIALOG_DESCRIPTION_SCOPE_VERSION;
  readonly findings: readonly AriaDialogDescriptionScopeFinding[];
  readonly uncertainties: readonly AriaDialogDescriptionScopeUncertainty[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (!input) invalid();
  validateSnapshot(input.before);
  validateSnapshot(input.after);
  const afterDocuments = new Map(input.after.documents.map((document) => [document.id, document]));
  const beforeRelationships = inspectAriaRelationshipTargets(input.before);
  const afterRelationships = inspectAriaRelationshipTargets(input.after);
  const findings: AriaDialogDescriptionScopeFinding[] = [];
  const uncertainties: AriaDialogDescriptionScopeUncertainty[] = [];

  for (const beforeDocument of input.before.documents) {
    for (const dialog of beforeDocument.nodes) {
      if (
        dialog.role !== 'dialog' ||
        dialog.ariaModal !== true ||
        dialog.id === undefined ||
        dialog.ariaDescribedby === undefined
      )
        continue;
      const afterDocument = afterDocuments.get(beforeDocument.id);
      const afterDialogs =
        afterDocument?.nodes.filter(
          (node) =>
            node.treeScope === dialog.treeScope &&
            node.id === dialog.id &&
            node.role === 'dialog' &&
            node.ariaModal === true,
        ) ?? [];
      if (
        afterDialogs.length !== 1 ||
        afterDialogs[0]?.ariaDescribedby !== dialog.ariaDescribedby
      ) {
        uncertainties.push({
          reason: 'owner_not_retained',
          document: beforeDocument.id,
          treeScope: dialog.treeScope,
          dialogId: dialog.id,
        });
        continue;
      }
      if (
        !beforeDocument.complete ||
        beforeDocument.dynamicContent ||
        !afterDocument?.complete ||
        afterDocument.dynamicContent
      )
        continue;

      const afterDialog = afterDialogs[0]!;
      const ids = tokens(dialog.ariaDescribedby);
      for (const targetId of ids) {
        const resolved = (
          results: ReturnType<typeof inspectAriaRelationshipTargets>['results'],
          documentId: string,
          owner: AriaDialogDescriptionNode,
        ) =>
          results.filter(
            (result) =>
              result.document === documentId &&
              result.treeScope === owner.treeScope &&
              result.attribute === 'aria-describedby' &&
              result.location.path === owner.location.path &&
              result.location.line === owner.location.line &&
              (result.location.column ?? null) === (owner.location.column ?? null) &&
              result.token === targetId,
          );
        const beforeRefs = resolved(beforeRelationships.results, beforeDocument.id, dialog);
        const afterRefs = resolved(afterRelationships.results, beforeDocument.id, afterDialog);
        if (
          beforeRefs.length === 0 ||
          afterRefs.length === 0 ||
          beforeRefs.some((reference) => reference.status !== 'resolved') ||
          afterRefs.some((reference) => reference.status !== 'resolved')
        ) {
          uncertainties.push({
            reason: 'reference_unresolved',
            document: beforeDocument.id,
            treeScope: dialog.treeScope,
            dialogId: dialog.id,
            targetId,
          });
          continue;
        }
        const beforeTargets = beforeDocument.nodes.filter(
          (node) => node.treeScope === dialog.treeScope && node.id === targetId,
        );
        const afterTargets = afterDocument.nodes.filter(
          (node) => node.treeScope === dialog.treeScope && node.id === targetId,
        );
        const beforeTarget = beforeTargets[0];
        const afterTarget = afterTargets[0];
        if (!beforeTarget || !afterTarget) continue;
        const former = containment(beforeDocument, dialog.treeScope, beforeTarget, dialog.id);
        const current = containment(afterDocument, dialog.treeScope, afterTarget, dialog.id);
        if (!former || !current) {
          uncertainties.push({
            reason: 'ancestry_unresolved',
            document: beforeDocument.id,
            treeScope: dialog.treeScope,
            dialogId: dialog.id,
            targetId,
          });
          continue;
        }
        if (former.insideDialog && !current.insideDialog && current.inInertBackground) {
          findings.push({
            code: 'dialog_description_moved_to_inert_background',
            document: beforeDocument.id,
            treeScope: dialog.treeScope,
            dialogId: dialog.id,
            targetId,
            dialogLocation: dialog.location,
            targetLocation: afterTarget.location,
            formerContainmentPath: former.path,
            advisory: true,
            evidenceLevel: 'static_tool',
            evidence: { source: 'static_tool', tier: 0 },
          });
        }
      }
    }
  }
  return {
    validatorVersion: ARIA_DIALOG_DESCRIPTION_SCOPE_VERSION,
    findings,
    uncertainties,
    evidenceCeiling: 'static_tool',
  };
}
