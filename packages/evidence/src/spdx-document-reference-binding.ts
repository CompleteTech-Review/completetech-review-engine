import type { LicenseNormalizationInput } from './license-expression-normalization.js';

/** Offline comparison of external SPDX reference bindings for retained expressions. */
export const SPDX_DOCUMENT_REFERENCE_BINDING_VERSION = '1.0.0';

const MAX_OBSERVATIONS = 2_000;
const MAX_BINDINGS = 10_000;
const MAX_TEXT = 1_024;
const MAX_EXPRESSION = 8_192;
const MAX_TOTAL = 1_000_000;
const identifier = /^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/;

export interface SpdxDocumentReferenceObservation {
  readonly name: string;
  readonly version: string;
  readonly expression: string;
  readonly sourceDocument: string;
  readonly fileReferences: readonly string[];
}

export interface SpdxDocumentReferenceBinding {
  readonly sourceDocument: string;
  readonly documentRef: string;
  readonly licenseRef: string;
  readonly namespace: string;
  readonly checksumIdentity: string;
}

export interface SpdxDocumentReferenceInventory {
  readonly observations: readonly SpdxDocumentReferenceObservation[];
  readonly bindings: readonly SpdxDocumentReferenceBinding[];
  readonly provenance: LicenseNormalizationInput['provenance'];
}

export interface SpdxDocumentReferenceBindingInput {
  readonly before: SpdxDocumentReferenceInventory;
  readonly after: SpdxDocumentReferenceInventory;
}

export interface SpdxDocumentReferenceChange {
  readonly name: string;
  readonly version: string;
  readonly sourceDocument: string;
  readonly documentRef: string;
  readonly licenseRef: string;
  readonly namespaceChanged: boolean;
  readonly checksumIdentityChanged: boolean;
  readonly before: { readonly namespace: string; readonly checksumIdentity: string };
  readonly after: { readonly namespace: string; readonly checksumIdentity: string };
  readonly fileReferences: readonly string[];
}

export type SpdxDocumentReferenceDiagnostic =
  | {
      readonly code: 'ambiguous-binding' | 'unresolved-binding';
      readonly side: 'before' | 'after';
      readonly sourceDocument: string;
      readonly documentRef: string;
      readonly licenseRef: string;
    }
  | {
      readonly code: 'ambiguous-observation';
      readonly side: 'before' | 'after';
      readonly name: string;
      readonly version: string;
    }
  | {
      readonly code: 'source-document-changed';
      readonly name: string;
      readonly version: string;
      readonly beforeSourceDocument: string;
      readonly afterSourceDocument: string;
    }
  | {
      readonly code: 'unrecognized-expression';
      readonly side: 'before';
      readonly name: string;
      readonly version: string;
      readonly sourceDocument: string;
    };

export interface SpdxDocumentReferenceBindingResult {
  readonly validatorVersion: string;
  readonly status: 'compared' | 'inconclusive';
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly changes: readonly SpdxDocumentReferenceChange[];
  readonly diagnostics: readonly SpdxDocumentReferenceDiagnostic[];
}

function validText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value.trim().length > 0 &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}
function key(...parts: string[]): string {
  return parts.map((part) => `${part.length}:${part}`).join('|');
}
function order(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}
function pairKey(source: string, doc: string, license: string): string {
  return key(source, doc, license);
}

function refs(expression: string): {
  refs: { documentRef: string; licenseRef: string }[];
  valid: boolean;
} {
  const tokens =
    expression.match(
      /DocumentRef-[A-Za-z0-9.-]+:LicenseRef-[A-Za-z0-9.-]+|LicenseRef-[A-Za-z0-9.-]+|DocumentRef-[A-Za-z0-9.-]+|[A-Za-z0-9.-]+\+?|[()]/g,
    ) ?? [];
  if (tokens.join('') !== expression.replace(/\s+/g, '')) return { refs: [], valid: false };
  const found: { documentRef: string; licenseRef: string }[] = [];
  for (const token of tokens) {
    if (token.startsWith('DocumentRef-') && token.includes(':')) {
      const [documentRef, licenseRef] = token.split(':');
      if (!identifier.test(documentRef!.slice(12)) || !identifier.test(licenseRef!.slice(11)))
        return { refs: [], valid: false };
      found.push({ documentRef: documentRef!, licenseRef: licenseRef! });
    } else if (token.startsWith('LicenseRef-') || token.startsWith('DocumentRef-'))
      return { refs: [], valid: false };
  }
  return { refs: found, valid: found.length > 0 };
}

function snapshot(inventory: SpdxDocumentReferenceInventory, side: 'before' | 'after') {
  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory))
    throw new Error('invalid input');
  const provenance = inventory.provenance;
  if (
    !provenance ||
    !['executed', 'caller_claimed', 'model_inferred'].includes(provenance.origin) ||
    !validText(provenance.tool, 256) ||
    !validText(provenance.version, 256)
  )
    throw new Error('invalid provenance');
  const observations = inventory.observations;
  const bindings = inventory.bindings;
  if (
    !Array.isArray(observations) ||
    observations.length > MAX_OBSERVATIONS ||
    !Array.isArray(bindings) ||
    bindings.length > MAX_BINDINGS
  )
    throw new Error('invalid input');
  let total = 0;
  const obs = new Map<string, SpdxDocumentReferenceObservation[]>();
  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) throw new Error('invalid observation');
    const value = observations[i]!;
    const { name, version, expression, sourceDocument, fileReferences } = value;
    if (
      !validText(name, MAX_TEXT) ||
      !validText(version, MAX_TEXT) ||
      !validText(expression, MAX_EXPRESSION) ||
      !validText(sourceDocument, MAX_TEXT) ||
      !Array.isArray(fileReferences) ||
      fileReferences.length > MAX_OBSERVATIONS
    )
      throw new Error('invalid observation');
    total += name.length + version.length + expression.length + sourceDocument.length;
    const files: string[] = [];
    for (let j = 0; j < fileReferences.length; j++) {
      const file = fileReferences[j];
      if (!Object.hasOwn(fileReferences, j) || !validText(file, MAX_TEXT))
        throw new Error('invalid file reference');
      total += file.length;
      files.push(file);
    }
    if (total > MAX_TOTAL) throw new Error('resource limit');
    const k = key(name, version);
    const list = obs.get(k) ?? [];
    list.push({ name, version, expression, sourceDocument, fileReferences: files });
    obs.set(k, list);
  }
  const table = new Map<string, SpdxDocumentReferenceBinding[]>();
  for (let i = 0; i < bindings.length; i++) {
    if (!Object.hasOwn(bindings, i)) throw new Error('invalid binding');
    const value = bindings[i]!;
    const { sourceDocument, documentRef, licenseRef, namespace, checksumIdentity } = value;
    if (
      !validText(sourceDocument, MAX_TEXT) ||
      !validText(namespace, MAX_TEXT) ||
      !validText(checksumIdentity, MAX_TEXT) ||
      !/^DocumentRef-[A-Za-z0-9.-]{1,128}$/.test(documentRef) ||
      !/^LicenseRef-[A-Za-z0-9.-]{1,128}$/.test(licenseRef)
    )
      throw new Error('invalid binding');
    total +=
      sourceDocument.length +
      documentRef.length +
      licenseRef.length +
      namespace.length +
      checksumIdentity.length;
    if (total > MAX_TOTAL) throw new Error('resource limit');
    const k = pairKey(sourceDocument, documentRef, licenseRef);
    const list = table.get(k) ?? [];
    list.push({ sourceDocument, documentRef, licenseRef, namespace, checksumIdentity });
    table.set(k, list);
  }
  return { obs, table, executed: provenance.origin === 'executed', side };
}

export function compareSpdxDocumentReferenceBindings(
  input: SpdxDocumentReferenceBindingInput,
): SpdxDocumentReferenceBindingResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const before = snapshot(input.before, 'before');
  const after = snapshot(input.after, 'after');
  const changes: SpdxDocumentReferenceChange[] = [];
  const diagnostics: SpdxDocumentReferenceDiagnostic[] = [];
  const keys = new Set([...before.obs.keys(), ...after.obs.keys()]);
  const ordered = [...keys].sort(order);
  for (const k of ordered) {
    const oldRows = before.obs.get(k) ?? [];
    const newRows = after.obs.get(k) ?? [];
    if (!oldRows.length || !newRows.length) continue;
    if (oldRows.length !== 1)
      diagnostics.push({
        code: 'ambiguous-observation',
        side: 'before',
        name: oldRows[0]!.name,
        version: oldRows[0]!.version,
      });
    if (newRows.length !== 1)
      diagnostics.push({
        code: 'ambiguous-observation',
        side: 'after',
        name: newRows[0]!.name,
        version: newRows[0]!.version,
      });
    if (oldRows.length !== 1 || newRows.length !== 1) continue;
    const old = oldRows[0]!;
    const next = newRows[0]!;
    if (old.expression !== next.expression) continue;
    if (old.sourceDocument !== next.sourceDocument) {
      diagnostics.push({
        code: 'source-document-changed',
        name: old.name,
        version: old.version,
        beforeSourceDocument: old.sourceDocument,
        afterSourceDocument: next.sourceDocument,
      });
      continue;
    }
    const oldRefs = refs(old.expression);
    const newRefs = refs(next.expression);
    if (!oldRefs.valid || !newRefs.valid) {
      if (old.expression.includes('DocumentRef'))
        diagnostics.push({
          code: 'unrecognized-expression',
          side: 'before',
          name: old.name,
          version: old.version,
          sourceDocument: old.sourceDocument,
        });
      continue;
    }
    for (const ref of oldRefs.refs) {
      const refKey = pairKey(old.sourceDocument, ref.documentRef, ref.licenseRef);
      const a = before.table.get(refKey) ?? [];
      const b = after.table.get(refKey) ?? [];
      for (const [list, side] of [
        [a, 'before'],
        [b, 'after'],
      ] as const) {
        if (list.length !== 1)
          diagnostics.push({
            code: list.length ? 'ambiguous-binding' : 'unresolved-binding',
            side,
            sourceDocument: old.sourceDocument,
            ...ref,
          });
      }
      if (a.length !== 1 || b.length !== 1) continue;
      const left = a[0]!;
      const right = b[0]!;
      if (left.namespace === right.namespace && left.checksumIdentity === right.checksumIdentity)
        continue;
      changes.push({
        name: old.name,
        version: old.version,
        sourceDocument: old.sourceDocument,
        ...ref,
        namespaceChanged: left.namespace !== right.namespace,
        checksumIdentityChanged: left.checksumIdentity !== right.checksumIdentity,
        before: { namespace: left.namespace, checksumIdentity: left.checksumIdentity },
        after: { namespace: right.namespace, checksumIdentity: right.checksumIdentity },
        fileReferences: [...new Set([...old.fileReferences, ...next.fileReferences])].sort(order),
      });
    }
  }
  return {
    validatorVersion: SPDX_DOCUMENT_REFERENCE_BINDING_VERSION,
    status: diagnostics.length ? 'inconclusive' : 'compared',
    evidenceLevel: before.executed && after.executed ? 'static_tool' : 'model_inferred',
    changes,
    diagnostics,
  };
}
