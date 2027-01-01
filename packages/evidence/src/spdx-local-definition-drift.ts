import type { LicenseNormalizationInput } from './license-expression-normalization.js';

/** Offline comparison of document-local SPDX LicenseRef definitions for retained expressions. */
export const SPDX_LOCAL_DEFINITION_DRIFT_VERSION = '1.0.0';

const MAX_OBSERVATIONS = 2_000;
const MAX_DEFINITIONS = 10_000;
const MAX_TEXT = 1_024;
const MAX_EXPRESSION = 8_192;
const MAX_TOTAL = 1_000_000;
const identifier = /^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/;

export interface SpdxLocalDefinitionObservation {
  readonly name: string;
  readonly version: string;
  readonly expression: string;
  readonly sourceDocument: string;
  readonly fileReferences: readonly string[];
}

export interface SpdxLocalLicenseDefinition {
  readonly sourceDocument: string;
  readonly licenseRef: string;
  readonly contentIdentity: string;
}

export interface SpdxLocalDefinitionInventory {
  readonly observations: readonly SpdxLocalDefinitionObservation[];
  readonly definitions: readonly SpdxLocalLicenseDefinition[];
  readonly complete: boolean;
  readonly provenance: LicenseNormalizationInput['provenance'];
}

export interface SpdxLocalDefinitionDriftInput {
  readonly before: SpdxLocalDefinitionInventory;
  readonly after: SpdxLocalDefinitionInventory;
}

export interface SpdxLocalDefinitionChange {
  readonly name: string;
  readonly version: string;
  readonly sourceDocument: string;
  readonly licenseRef: string;
  readonly beforeContentIdentity: string;
  readonly afterContentIdentity: string;
  readonly fileReferences: readonly string[];
}

export interface SpdxLocalDefinitionMissing {
  readonly side: 'before' | 'after';
  readonly name: string;
  readonly version: string;
  readonly sourceDocument: string;
  readonly licenseRef: string;
  readonly fileReferences: readonly string[];
}

export type SpdxLocalDefinitionDiagnostic =
  | {
      readonly code: 'incomplete-inventory';
      readonly side: 'before' | 'after';
    }
  | {
      readonly code: 'ambiguous-definition';
      readonly side: 'before' | 'after';
      readonly sourceDocument: string;
      readonly licenseRef: string;
      readonly conflicting: boolean;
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

export interface SpdxLocalDefinitionDriftResult {
  readonly validatorVersion: string;
  readonly status: 'compared' | 'inconclusive';
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly changes: readonly SpdxLocalDefinitionChange[];
  readonly missingDefinitions: readonly SpdxLocalDefinitionMissing[];
  readonly diagnostics: readonly SpdxLocalDefinitionDiagnostic[];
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

function definitionKey(sourceDocument: string, licenseRef: string): string {
  return key(sourceDocument, licenseRef);
}

function localRefs(expression: string): { refs: string[]; valid: boolean } {
  const tokens =
    expression.match(
      /DocumentRef-[A-Za-z0-9.-]*:LicenseRef-[A-Za-z0-9.-]*|LicenseRef-[A-Za-z0-9.-]*|DocumentRef-[A-Za-z0-9.-]*|[A-Za-z0-9.-]+\+?|[()]/g,
    ) ?? [];
  if (tokens.join('') !== expression.replace(/\s+/g, '')) return { refs: [], valid: false };
  const found = new Set<string>();
  for (const token of tokens) {
    if (token.startsWith('DocumentRef-') && token.includes(':')) {
      // External DocumentRef handling belongs to spdx-document-reference-binding.ts.
      continue;
    }
    if (token.startsWith('LicenseRef-')) {
      if (!identifier.test(token.slice(11))) return { refs: [], valid: false };
      found.add(token);
    }
  }
  return { refs: [...found].sort(order), valid: true };
}

function hasLocalLicenseRef(expression: string): boolean {
  return /(^|[^:])LicenseRef-/.test(expression);
}

function snapshot(inventory: SpdxLocalDefinitionInventory, side: 'before' | 'after') {
  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory))
    throw new Error('invalid input');
  if (typeof inventory.complete !== 'boolean') throw new Error('invalid input');
  const provenance = inventory.provenance;
  if (
    !provenance ||
    !['executed', 'caller_claimed', 'model_inferred'].includes(provenance.origin) ||
    !validText(provenance.tool, 256) ||
    !validText(provenance.version, 256)
  )
    throw new Error('invalid provenance');
  const observations = inventory.observations;
  const definitions = inventory.definitions;
  if (
    !Array.isArray(observations) ||
    observations.length > MAX_OBSERVATIONS ||
    !Array.isArray(definitions) ||
    definitions.length > MAX_DEFINITIONS
  )
    throw new Error('invalid input');
  let total = 0;
  const obs = new Map<string, SpdxLocalDefinitionObservation[]>();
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
  const table = new Map<string, SpdxLocalLicenseDefinition[]>();
  for (let i = 0; i < definitions.length; i++) {
    if (!Object.hasOwn(definitions, i)) throw new Error('invalid definition');
    const value = definitions[i]!;
    const { sourceDocument, licenseRef, contentIdentity } = value;
    if (
      !validText(sourceDocument, MAX_TEXT) ||
      !validText(contentIdentity, MAX_TEXT) ||
      typeof licenseRef !== 'string' ||
      !licenseRef.startsWith('LicenseRef-') ||
      !identifier.test(licenseRef.slice(11))
    )
      throw new Error('invalid definition');
    total += sourceDocument.length + licenseRef.length + contentIdentity.length;
    if (total > MAX_TOTAL) throw new Error('resource limit');
    const k = definitionKey(sourceDocument, licenseRef);
    const list = table.get(k) ?? [];
    list.push({ sourceDocument, licenseRef, contentIdentity });
    table.set(k, list);
  }
  return {
    obs,
    table,
    complete: inventory.complete,
    executed: provenance.origin === 'executed',
    side,
  };
}

export function compareSpdxLocalDefinitions(
  input: SpdxLocalDefinitionDriftInput,
): SpdxLocalDefinitionDriftResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const before = snapshot(input.before, 'before');
  const after = snapshot(input.after, 'after');
  const changes: SpdxLocalDefinitionChange[] = [];
  const missingDefinitions: SpdxLocalDefinitionMissing[] = [];
  const diagnostics: SpdxLocalDefinitionDiagnostic[] = [];
  const evidenceLevel = before.executed && after.executed ? 'static_tool' : 'model_inferred';

  if (!before.complete) diagnostics.push({ code: 'incomplete-inventory', side: 'before' });
  if (!after.complete) diagnostics.push({ code: 'incomplete-inventory', side: 'after' });
  if (!before.complete || !after.complete) {
    return {
      validatorVersion: SPDX_LOCAL_DEFINITION_DRIFT_VERSION,
      status: 'inconclusive',
      evidenceLevel,
      changes,
      missingDefinitions,
      diagnostics,
    };
  }

  const keys = new Set([...before.obs.keys(), ...after.obs.keys()]);
  const ordered = [...keys].sort(order);
  const reportedAmbiguous = new Set<string>();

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
    const parsed = localRefs(old.expression);
    if (!parsed.valid) {
      if (hasLocalLicenseRef(old.expression))
        diagnostics.push({
          code: 'unrecognized-expression',
          side: 'before',
          name: old.name,
          version: old.version,
          sourceDocument: old.sourceDocument,
        });
      continue;
    }
    if (parsed.refs.length === 0) continue;
    const fileReferences = [...new Set([...old.fileReferences, ...next.fileReferences])].sort(
      order,
    );
    for (const licenseRef of parsed.refs) {
      const defKey = definitionKey(old.sourceDocument, licenseRef);
      const a = before.table.get(defKey) ?? [];
      const b = after.table.get(defKey) ?? [];
      for (const [list, side] of [
        [a, 'before'],
        [b, 'after'],
      ] as const) {
        if (list.length === 0) {
          missingDefinitions.push({
            side,
            name: old.name,
            version: old.version,
            sourceDocument: old.sourceDocument,
            licenseRef,
            fileReferences,
          });
        } else if (list.length > 1) {
          const diagKey = key(side, old.sourceDocument, licenseRef);
          if (!reportedAmbiguous.has(diagKey)) {
            reportedAmbiguous.add(diagKey);
            const identities = new Set(list.map((entry) => entry.contentIdentity));
            diagnostics.push({
              code: 'ambiguous-definition',
              side,
              sourceDocument: old.sourceDocument,
              licenseRef,
              conflicting: identities.size > 1,
            });
          }
        }
      }
      if (a.length !== 1 || b.length !== 1) continue;
      const left = a[0]!;
      const right = b[0]!;
      if (left.contentIdentity === right.contentIdentity) continue;
      changes.push({
        name: old.name,
        version: old.version,
        sourceDocument: old.sourceDocument,
        licenseRef,
        beforeContentIdentity: left.contentIdentity,
        afterContentIdentity: right.contentIdentity,
        fileReferences,
      });
    }
  }

  return {
    validatorVersion: SPDX_LOCAL_DEFINITION_DRIFT_VERSION,
    status: diagnostics.length ? 'inconclusive' : 'compared',
    evidenceLevel,
    changes,
    missingDefinitions,
    diagnostics,
  };
}
