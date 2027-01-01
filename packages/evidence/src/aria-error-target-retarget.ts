import {
  ARIA_ERROR_MESSAGE_MAX_DOCUMENTS,
  ARIA_ERROR_MESSAGE_MAX_NODES,
  ARIA_ERROR_MESSAGE_MAX_REFERENCES,
  inspectAriaErrorMessageLinks,
  type AriaErrorMessageDocument,
  type AriaErrorMessageLocation,
  type AriaErrorMessageNode,
  type AriaErrorMessageResult,
} from './aria-error-message-links.js';

/** Bounded offline comparison of explicit ARIA error-message target ownership across snapshots. */
export const ARIA_ERROR_TARGET_RETARGET_VERSION = '1.0.0';
export const ARIA_ERROR_TARGET_RETARGET_MAX_DOCUMENTS = ARIA_ERROR_MESSAGE_MAX_DOCUMENTS;
export const ARIA_ERROR_TARGET_RETARGET_MAX_NODES = ARIA_ERROR_MESSAGE_MAX_NODES;
export const ARIA_ERROR_TARGET_RETARGET_MAX_REFERENCES = ARIA_ERROR_MESSAGE_MAX_REFERENCES;
export const ARIA_ERROR_TARGET_RETARGET_MAX_OWNERS = 20_000;
export const ARIA_ERROR_TARGET_RETARGET_MAX_OWNERS_PER_TARGET = 256;
export const ARIA_ERROR_TARGET_RETARGET_MAX_CHARACTERS = 1_000_000;

export interface AriaErrorTargetRetargetNode extends AriaErrorMessageNode {
  /** Stable caller-provided identity for a referencing control. */
  readonly controlId?: string;
  /** Stable caller-provided identity for a target element with an `id`. */
  readonly targetId?: string;
  /** Explicit declared owning control IDs for a target element (supports shared messages). */
  readonly ownerControlIds?: readonly string[];
}

export interface AriaErrorTargetRetargetDocument extends Omit<AriaErrorMessageDocument, 'nodes'> {
  readonly nodes: readonly AriaErrorTargetRetargetNode[];
}

export interface AriaErrorTargetRetargetSnapshot {
  readonly documents: readonly AriaErrorTargetRetargetDocument[];
}

export interface AriaErrorTargetRetargetInput {
  readonly before: AriaErrorTargetRetargetSnapshot;
  readonly after: AriaErrorTargetRetargetSnapshot;
}

export interface AriaErrorTargetRetargetFinding {
  readonly rule: 'aria/errormessage-owner-retarget';
  readonly status: 'newly_mismatched_owner';
  readonly controlId: string;
  readonly document: string;
  readonly treeScope: string;
  readonly controlLocation: AriaErrorMessageLocation;
  readonly token: string;
  readonly targetId: string;
  readonly targetLocation: AriaErrorMessageLocation;
  readonly ownerControlIds: readonly string[];
  readonly before: {
    readonly document: string;
    readonly treeScope: string;
    readonly token: string;
    readonly targetId: string;
    readonly controlLocation: AriaErrorMessageLocation;
    readonly targetLocation: AriaErrorMessageLocation;
    readonly ownerControlIds: readonly string[];
  };
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export type AriaErrorTargetRetargetUncertaintyReason =
  | 'dynamic_content'
  | 'incomplete_document'
  | 'duplicate_target'
  | 'missing_target'
  | 'unknown_validity'
  | 'missing_baseline'
  | 'baseline_unresolved';

export interface AriaErrorTargetRetargetUncertainty {
  readonly reason: AriaErrorTargetRetargetUncertaintyReason;
  readonly controlId: string;
  readonly document: string;
  readonly treeScope: string;
  readonly location: AriaErrorMessageLocation;
  readonly token: string;
}

export interface AriaErrorTargetRetargetResult {
  readonly validatorVersion: typeof ARIA_ERROR_TARGET_RETARGET_VERSION;
  readonly findings: readonly AriaErrorTargetRetargetFinding[];
  readonly uncertainties: readonly AriaErrorTargetRetargetUncertainty[];
}

interface IndexedControl {
  readonly controlId: string;
  readonly document: string;
  readonly treeScope: string;
  readonly location: AriaErrorMessageLocation;
  readonly token: string;
  readonly documentComplete: boolean;
  readonly documentDynamic: boolean;
  readonly resolution: AriaErrorMessageResult;
}

interface IndexedTarget {
  readonly targetId: string;
  readonly document: string;
  readonly treeScope: string;
  readonly id: string;
  readonly location: AriaErrorMessageLocation;
  readonly ownerControlIds: readonly string[];
}

interface IndexedSnapshot {
  readonly controlsInOrder: readonly IndexedControl[];
  readonly controlsById: ReadonlyMap<string, IndexedControl>;
  readonly targetsByScopeId: ReadonlyMap<string, IndexedTarget>;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function isLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !hasControl(value);
}

function cloneLocation(location: AriaErrorMessageLocation): AriaErrorMessageLocation {
  return {
    path: location.path,
    line: location.line,
    ...(location.column === undefined ? {} : { column: location.column }),
  };
}

function scopeIdKey(documentId: string, treeScope: string, id: string): string {
  return JSON.stringify([documentId, treeScope, id]);
}

function indexSnapshot(snapshot: AriaErrorTargetRetargetSnapshot): IndexedSnapshot {
  if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.documents)) invalid();

  const linkInput: { readonly documents: readonly AriaErrorMessageDocument[] } = {
    documents: snapshot.documents,
  };
  const linkOutput = inspectAriaErrorMessageLinks(linkInput);

  const seenControlIds = new Set<string>();
  const seenTargetIds = new Set<string>();
  const controlsInOrder: IndexedControl[] = [];
  const controlsById = new Map<string, IndexedControl>();
  const targetsByScopeId = new Map<string, IndexedTarget>();

  let characters = 0;
  let ownerCount = 0;
  let resultIndex = 0;

  for (const doc of snapshot.documents) {
    for (const node of doc.nodes) {
      if (node.controlId !== undefined) {
        if (!isLabel(node.controlId) || seenControlIds.has(node.controlId)) invalid();
        seenControlIds.add(node.controlId);
        characters += node.controlId.length;
      }

      if (node.targetId !== undefined) {
        if (!isLabel(node.targetId) || seenTargetIds.has(node.targetId)) invalid();
        seenTargetIds.add(node.targetId);
        characters += node.targetId.length;
      }

      if (node.id !== undefined) {
        if (node.targetId === undefined || !Array.isArray(node.ownerControlIds)) invalid();
        if (
          node.ownerControlIds.length === 0 ||
          node.ownerControlIds.length > ARIA_ERROR_TARGET_RETARGET_MAX_OWNERS_PER_TARGET
        )
          invalid();
        const uniqueOwners = new Set<string>();
        const clonedOwners: string[] = [];
        for (const owner of node.ownerControlIds) {
          if (!isLabel(owner) || uniqueOwners.has(owner)) invalid();
          uniqueOwners.add(owner);
          clonedOwners.push(owner);
          characters += owner.length;
          if (++ownerCount > ARIA_ERROR_TARGET_RETARGET_MAX_OWNERS) invalid();
        }
        const key = scopeIdKey(doc.id, node.treeScope, node.id);
        if (!targetsByScopeId.has(key)) {
          targetsByScopeId.set(key, {
            targetId: node.targetId,
            document: doc.id,
            treeScope: node.treeScope,
            id: node.id,
            location: cloneLocation(node.location),
            ownerControlIds: clonedOwners,
          });
        }
      } else if (node.ownerControlIds !== undefined) {
        if (
          !Array.isArray(node.ownerControlIds) ||
          node.ownerControlIds.length > ARIA_ERROR_TARGET_RETARGET_MAX_OWNERS_PER_TARGET
        )
          invalid();
        for (const owner of node.ownerControlIds) {
          if (!isLabel(owner)) invalid();
          characters += owner.length;
          if (++ownerCount > ARIA_ERROR_TARGET_RETARGET_MAX_OWNERS) invalid();
        }
      }

      if (characters > ARIA_ERROR_TARGET_RETARGET_MAX_CHARACTERS) invalid();

      if (node.ariaErrormessage !== undefined) {
        if (node.controlId === undefined) invalid();
        const resolution = linkOutput.results[resultIndex++];
        if (!resolution) invalid();
        const entry: IndexedControl = {
          controlId: node.controlId,
          document: doc.id,
          treeScope: node.treeScope,
          location: cloneLocation(node.location),
          token: node.ariaErrormessage,
          documentComplete: doc.complete,
          documentDynamic: doc.dynamicContent,
          resolution,
        };
        controlsInOrder.push(entry);
        controlsById.set(entry.controlId, entry);
      }
    }
  }

  return { controlsInOrder, controlsById, targetsByScopeId };
}

function resolveUniqueTarget(
  control: IndexedControl,
  snapshot: IndexedSnapshot,
): IndexedTarget | undefined {
  if (
    !control.documentComplete ||
    control.documentDynamic ||
    control.resolution.status !== 'resolved'
  ) {
    return undefined;
  }
  return snapshot.targetsByScopeId.get(
    scopeIdKey(control.document, control.treeScope, control.token),
  );
}

/**
 * Compares two caller-normalized snapshots using the existing error-message resolver and reports
 * only invalid controls that still resolve a unique ID whose declared owners no longer include the
 * control. Never infers ownership from text, proximity, or DOM order and never runs a browser.
 */
export function inspectAriaErrorTargetRetargets(
  input: AriaErrorTargetRetargetInput,
): AriaErrorTargetRetargetResult {
  if (!input || typeof input !== 'object') invalid();

  const before = indexSnapshot(input.before);
  const after = indexSnapshot(input.after);

  const findings: AriaErrorTargetRetargetFinding[] = [];
  const uncertainties: AriaErrorTargetRetargetUncertainty[] = [];

  for (const afterControl of after.controlsInOrder) {
    if (afterControl.resolution.status === 'not-invalid') continue;

    const baseUncertainty = {
      controlId: afterControl.controlId,
      document: afterControl.document,
      treeScope: afterControl.treeScope,
      location: cloneLocation(afterControl.location),
      token: afterControl.token,
    };

    if (afterControl.documentDynamic) {
      uncertainties.push({ reason: 'dynamic_content', ...baseUncertainty });
      continue;
    }
    if (!afterControl.documentComplete) {
      uncertainties.push({ reason: 'incomplete_document', ...baseUncertainty });
      continue;
    }
    if (afterControl.resolution.status === 'duplicate') {
      uncertainties.push({ reason: 'duplicate_target', ...baseUncertainty });
      continue;
    }
    if (afterControl.resolution.status === 'missing') {
      uncertainties.push({ reason: 'missing_target', ...baseUncertainty });
      continue;
    }
    if (afterControl.resolution.status === 'unknown') {
      uncertainties.push({ reason: 'unknown_validity', ...baseUncertainty });
      continue;
    }

    const afterTarget = resolveUniqueTarget(afterControl, after);
    if (!afterTarget) {
      uncertainties.push({ reason: 'missing_target', ...baseUncertainty });
      continue;
    }

    if (afterTarget.ownerControlIds.includes(afterControl.controlId)) continue;

    const beforeControl = before.controlsById.get(afterControl.controlId);
    if (!beforeControl) {
      uncertainties.push({ reason: 'missing_baseline', ...baseUncertainty });
      continue;
    }
    if (beforeControl.documentDynamic) {
      uncertainties.push({ reason: 'dynamic_content', ...baseUncertainty });
      continue;
    }
    if (!beforeControl.documentComplete) {
      uncertainties.push({ reason: 'incomplete_document', ...baseUncertainty });
      continue;
    }

    const beforeTarget = resolveUniqueTarget(beforeControl, before);
    if (!beforeTarget) {
      uncertainties.push({ reason: 'baseline_unresolved', ...baseUncertainty });
      continue;
    }

    if (!beforeTarget.ownerControlIds.includes(beforeControl.controlId)) continue;

    findings.push({
      rule: 'aria/errormessage-owner-retarget',
      status: 'newly_mismatched_owner',
      controlId: afterControl.controlId,
      document: afterControl.document,
      treeScope: afterControl.treeScope,
      controlLocation: cloneLocation(afterControl.location),
      token: afterControl.token,
      targetId: afterTarget.targetId,
      targetLocation: cloneLocation(afterTarget.location),
      ownerControlIds: [...afterTarget.ownerControlIds],
      before: {
        document: beforeControl.document,
        treeScope: beforeControl.treeScope,
        token: beforeControl.token,
        targetId: beforeTarget.targetId,
        controlLocation: cloneLocation(beforeControl.location),
        targetLocation: cloneLocation(beforeTarget.location),
        ownerControlIds: [...beforeTarget.ownerControlIds],
      },
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }

  return {
    validatorVersion: ARIA_ERROR_TARGET_RETARGET_VERSION,
    findings,
    uncertainties,
  };
}
