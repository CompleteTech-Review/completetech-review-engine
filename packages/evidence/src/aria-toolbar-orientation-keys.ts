import { repositoryRelativePath } from './changed-lines.js';

export const ARIA_TOOLBAR_ORIENTATION_KEYS_VERSION = '1.0.0';
const MAX_DOCUMENTS = 200;
const MAX_NODES = 20_000;
const MAX_TOKENS = 20_000;

export interface AriaToolbarLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaToolbarNode {
  readonly kind: 'toolbar';
  readonly id: string;
  readonly treeScope: string;
  readonly orientation?: 'horizontal' | 'vertical';
  readonly location: AriaToolbarLocation;
}
export interface AriaToolbarKeyNode {
  readonly kind: 'key-binding';
  readonly toolbarId: string;
  readonly treeScope: string;
  readonly keys: readonly string[];
  readonly dynamicHandler?: boolean;
  readonly location: AriaToolbarLocation;
}
export type AriaToolbarOrientationNode = AriaToolbarNode | AriaToolbarKeyNode;
export interface AriaToolbarOrientationDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaToolbarOrientationNode[];
}
export interface AriaToolbarOrientationKeysInput {
  readonly mapping: {
    readonly version: string;
    readonly orientationKeyMismatch: readonly string[];
  };
  readonly before: readonly AriaToolbarOrientationDocument[];
  readonly after: readonly AriaToolbarOrientationDocument[];
}
export interface AriaToolbarOrientationKeysResult {
  readonly document: string;
  readonly treeScope: string;
  readonly toolbarId: string;
  readonly location: AriaToolbarLocation;
  readonly beforeOrientation?: 'horizontal' | 'vertical';
  readonly afterOrientation?: 'horizontal' | 'vertical';
  readonly status: 'discrepancy' | 'unchanged' | 'unknown';
}
export interface AriaToolbarOrientationKeysObservation {
  readonly code: 'toolbar_orientation_key_axis_mismatch';
  readonly toolbarId: string;
  readonly location: AriaToolbarLocation;
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const label = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
};
function validLocation(location: AriaToolbarLocation): boolean {
  if (
    !location ||
    typeof location.path !== 'string' ||
    location.path.length > 512 ||
    !Number.isSafeInteger(location.line) ||
    location.line < 1 ||
    (location.column !== undefined &&
      (!Number.isSafeInteger(location.column) || location.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(location.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
const tokens = (keys: readonly string[]) => new Set(keys);
const pairFor = (orientation: 'horizontal' | 'vertical') =>
  orientation === 'horizontal' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];

/** Compares explicit normalized toolbar and directional-key inventories; it does not inspect code. */
export function compareAriaToolbarOrientationKeys(input: AriaToolbarOrientationKeysInput): {
  readonly validatorVersion: typeof ARIA_TOOLBAR_ORIENTATION_KEYS_VERSION;
  readonly mappingVersion: string;
  readonly results: readonly AriaToolbarOrientationKeysResult[];
  readonly observations: readonly AriaToolbarOrientationKeysObservation[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (
    !input ||
    !input.mapping ||
    typeof input.mapping.version !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(input.mapping.version) ||
    !Array.isArray(input.mapping.orientationKeyMismatch) ||
    input.mapping.orientationKeyMismatch.length > 20 ||
    input.mapping.orientationKeyMismatch.some(
      (item) => typeof item !== 'string' || item.length > 128 || !/^\d+\.\d+\.\d+$/.test(item),
    ) ||
    new Set(input.mapping.orientationKeyMismatch).size !==
      input.mapping.orientationKeyMismatch.length ||
    !Array.isArray(input.before) ||
    !Array.isArray(input.after) ||
    input.before.length > MAX_DOCUMENTS ||
    input.after.length > MAX_DOCUMENTS
  )
    invalid();

  let nodeCount = 0;
  let tokenCount = 0;
  let characters =
    input.mapping.version.length +
    input.mapping.orientationKeyMismatch.reduce((n, item) => n + item.length, 0);
  const read = (documents: readonly AriaToolbarOrientationDocument[]) => {
    const result = new Map<
      string,
      {
        doc: AriaToolbarOrientationDocument;
        toolbars: AriaToolbarNode[];
        keys: AriaToolbarKeyNode[];
      }
    >();
    for (const doc of documents) {
      if (
        !doc ||
        !label(doc.id) ||
        result.has(doc.id) ||
        typeof doc.complete !== 'boolean' ||
        typeof doc.dynamicContent !== 'boolean' ||
        !Array.isArray(doc.nodes)
      )
        invalid();
      characters += doc.id.length;
      nodeCount += doc.nodes.length;
      if (characters > 1_000_000 || nodeCount > MAX_NODES) invalid();
      const entry = { doc, toolbars: [] as AriaToolbarNode[], keys: [] as AriaToolbarKeyNode[] };
      for (const node of doc.nodes) {
        if (
          !node ||
          (node.kind !== 'toolbar' && node.kind !== 'key-binding') ||
          !label(node.treeScope) ||
          !validLocation(node.location)
        )
          invalid();
        characters += node.treeScope.length + node.location.path.length;
        if (node.kind === 'toolbar') {
          if (
            !label(node.id) ||
            (node.orientation !== undefined &&
              node.orientation !== 'horizontal' &&
              node.orientation !== 'vertical')
          )
            invalid();
          characters += node.id.length;
          entry.toolbars.push(node);
        } else {
          if (
            !label(node.toolbarId) ||
            !Array.isArray(node.keys) ||
            (node.dynamicHandler !== undefined && typeof node.dynamicHandler !== 'boolean')
          )
            invalid();
          characters += node.toolbarId.length;
          for (const key of node.keys) {
            if (!label(key)) invalid();
            characters += key.length;
          }
          tokenCount += node.keys.length;
          if (tokenCount > MAX_TOKENS) invalid();
          entry.keys.push(node);
        }
        if (characters > 1_000_000) invalid();
      }
      result.set(doc.id, entry);
    }
    return result;
  };
  const before = read(input.before);
  const after = read(input.after);
  const results: AriaToolbarOrientationKeysResult[] = [];
  const observations: AriaToolbarOrientationKeysObservation[] = [];
  for (const [documentId, oldDoc] of before) {
    const newDoc = after.get(documentId);
    if (!newDoc) continue;
    const oldByKey = new Map<string, AriaToolbarNode[]>();
    const newByKey = new Map<string, AriaToolbarNode[]>();
    const keyOf = (node: AriaToolbarNode) => `${node.treeScope}\u0000${node.id}`;
    for (const node of oldDoc.toolbars)
      oldByKey.set(keyOf(node), [...(oldByKey.get(keyOf(node)) ?? []), node]);
    for (const node of newDoc.toolbars)
      newByKey.set(keyOf(node), [...(newByKey.get(keyOf(node)) ?? []), node]);
    for (const [stableKey, oldMatches] of oldByKey) {
      const newMatches = newByKey.get(stableKey);
      if (!newMatches) continue;
      const oldToolbar = oldMatches[0]!;
      const newToolbar = newMatches[0]!;
      const base = {
        document: documentId,
        treeScope: oldToolbar.treeScope,
        toolbarId: oldToolbar.id,
        location: newToolbar.location,
      };
      if (
        oldMatches.length !== 1 ||
        newMatches.length !== 1 ||
        !oldDoc.doc.complete ||
        !newDoc.doc.complete ||
        oldDoc.doc.dynamicContent ||
        newDoc.doc.dynamicContent
      ) {
        results.push({ ...base, status: 'unknown' });
        continue;
      }
      const beforeOrientation = oldToolbar.orientation ?? 'horizontal';
      const afterOrientation = newToolbar.orientation ?? 'horizontal';
      const oldKeys = oldDoc.keys.filter(
        (item) => item.treeScope === oldToolbar.treeScope && item.toolbarId === oldToolbar.id,
      );
      const newKeys = newDoc.keys.filter(
        (item) => item.treeScope === newToolbar.treeScope && item.toolbarId === newToolbar.id,
      );
      if (
        oldKeys.some((item) => item.dynamicHandler) ||
        newKeys.some((item) => item.dynamicHandler)
      ) {
        results.push({ ...base, beforeOrientation, afterOrientation, status: 'unknown' });
        continue;
      }
      const beforeObserved = tokens(oldKeys.flatMap((item) => [...item.keys]));
      const afterObserved = tokens(newKeys.flatMap((item) => [...item.keys]));
      if (
        beforeOrientation === afterOrientation ||
        beforeObserved.size === 0 ||
        afterObserved.size === 0
      ) {
        results.push({ ...base, beforeOrientation, afterOrientation, status: 'unchanged' });
        continue;
      }
      const newPair = pairFor(afterOrientation);
      const oldPair = pairFor(beforeOrientation);
      const beforeHasOldAxis = oldPair.every((key) => beforeObserved.has(key));
      const afterHasOldAxis = oldPair.every((key) => afterObserved.has(key));
      const afterHasNewAxis = newPair.every((key) => afterObserved.has(key));
      if (beforeHasOldAxis && afterHasOldAxis && !afterHasNewAxis) {
        results.push({ ...base, beforeOrientation, afterOrientation, status: 'discrepancy' });
        observations.push({
          code: 'toolbar_orientation_key_axis_mismatch',
          toolbarId: oldToolbar.id,
          location: newToolbar.location,
          wcag: [...input.mapping.orientationKeyMismatch],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
      } else if (!afterHasNewAxis && !afterHasOldAxis) {
        results.push({ ...base, beforeOrientation, afterOrientation, status: 'unknown' });
      } else if (!afterHasNewAxis && !beforeHasOldAxis) {
        results.push({ ...base, beforeOrientation, afterOrientation, status: 'unknown' });
      } else {
        results.push({ ...base, beforeOrientation, afterOrientation, status: 'unchanged' });
      }
    }
  }
  return {
    validatorVersion: ARIA_TOOLBAR_ORIENTATION_KEYS_VERSION,
    mappingVersion: input.mapping.version,
    results,
    observations,
    evidenceCeiling: 'static_tool',
  };
}
