/**
 * Offline comparison of i18next namespace inventories over the single-tree
 * compareLocaleResources helper. Compares only matching namespaces in caller
 * order, preserves source and target file labels, distinguishes missing
 * namespaces in complete inventories from unobserved ones, and emits
 * static_tool diagnostics without translation bodies. Performs no fallback
 * inference, translation loading, or I/O.
 */

import { compareLocaleResources, type LocaleDiagnostic } from './locale-resource-validation.js';

export const LOCALE_NAMESPACE_COVERAGE_VERSION = '1.0.0';

export const LOCALE_NAMESPACE_COVERAGE_LIMITS = {
  maxNamespaces: 256,
  maxResourceObservations: 512,
  maxNamespaceLength: 256,
  maxFilePathLength: 1024,
  maxDiagnostics: 20_000,
} as const;

export interface NamespaceResourceObservation {
  readonly namespace: string;
  readonly file: string;
  readonly tree: unknown;
  readonly complete: boolean;
}

export interface LocaleNamespaceCoverageInput {
  readonly namespaces: readonly string[];
  readonly requiredKeysByNamespace: Readonly<Record<string, readonly (readonly string[])[]>>;
  readonly sourceResources: readonly NamespaceResourceObservation[];
  readonly targetResources: readonly NamespaceResourceObservation[];
  readonly sourceNamespacesComplete: boolean;
  readonly targetNamespacesComplete: boolean;
  readonly interpolation: { readonly prefix: string; readonly suffix: string };
}

export type LocaleNamespaceStatus =
  | 'compared'
  | 'missing-namespace'
  | 'unknown-namespace'
  | 'missing-source-namespace'
  | 'unknown-source-namespace';

export type LocaleNamespaceDiagnosticCode =
  | LocaleDiagnostic['code']
  | 'missing-namespace'
  | 'unknown-namespace'
  | 'missing-source-namespace'
  | 'unknown-source-namespace';

export interface LocaleNamespaceComparisonSummary {
  readonly namespace: string;
  readonly status: LocaleNamespaceStatus;
  readonly sourceFile?: string;
  readonly targetFile?: string;
  readonly validatorVersion?: string;
}

export interface LocaleNamespaceDiagnostic {
  readonly code: LocaleNamespaceDiagnosticCode;
  readonly namespace: string;
  readonly sourceFile?: string;
  readonly targetFile?: string;
  readonly path?: readonly string[];
  readonly variable?: string;
  readonly escaping?: 'escaped' | 'unescaped';
}

export interface LocaleNamespaceCoverageResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly resourceValidatorVersion: string;
  readonly namespaces: readonly LocaleNamespaceComparisonSummary[];
  readonly diagnostics: readonly LocaleNamespaceDiagnostic[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertNoSymbols(obj: object): void {
  if (Object.getOwnPropertySymbols(obj).length > 0) throw new Error('invalid input');
}

function readDataProperty(obj: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(obj, key);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}

function validateLabel(value: unknown, maxLength: number, errorMessage: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(errorMessage);
  }
  return value;
}

function indexResources(raw: unknown): Map<string, NamespaceResourceObservation> {
  if (!Array.isArray(raw)) throw new Error('invalid input');
  if (raw.length > LOCALE_NAMESPACE_COVERAGE_LIMITS.maxResourceObservations) {
    throw new Error('resource limit');
  }

  const index = new Map<string, NamespaceResourceObservation>();
  for (let i = 0; i < raw.length; i++) {
    if (!Object.hasOwn(raw, i)) throw new Error('invalid input');
    const item = raw[i];
    if (!isPlainObject(item)) throw new Error('invalid input');
    assertNoSymbols(item);

    const namespace = validateLabel(
      readDataProperty(item, 'namespace'),
      LOCALE_NAMESPACE_COVERAGE_LIMITS.maxNamespaceLength,
      'invalid namespace',
    );
    const file = validateLabel(
      readDataProperty(item, 'file'),
      LOCALE_NAMESPACE_COVERAGE_LIMITS.maxFilePathLength,
      'invalid file',
    );
    const tree = readDataProperty(item, 'tree');
    const complete = readDataProperty(item, 'complete');
    if (typeof complete !== 'boolean') throw new Error('invalid input');

    if (index.has(namespace)) throw new Error('duplicate namespace record');
    index.set(namespace, { namespace, file, tree, complete });
  }
  return index;
}

export function compareLocaleNamespaces(
  input: LocaleNamespaceCoverageInput,
): LocaleNamespaceCoverageResult {
  if (!isPlainObject(input)) throw new Error('invalid input');
  assertNoSymbols(input);

  const rawNamespaces = readDataProperty(input, 'namespaces');
  const rawRequiredKeys = readDataProperty(input, 'requiredKeysByNamespace');
  const sourceNamespacesComplete = readDataProperty(input, 'sourceNamespacesComplete');
  const targetNamespacesComplete = readDataProperty(input, 'targetNamespacesComplete');
  const interpolation = readDataProperty(input, 'interpolation');

  if (
    !Array.isArray(rawNamespaces) ||
    !isPlainObject(rawRequiredKeys) ||
    typeof sourceNamespacesComplete !== 'boolean' ||
    typeof targetNamespacesComplete !== 'boolean' ||
    !isPlainObject(interpolation)
  ) {
    throw new Error('invalid input');
  }
  assertNoSymbols(rawRequiredKeys);
  assertNoSymbols(interpolation);

  if (rawNamespaces.length > LOCALE_NAMESPACE_COVERAGE_LIMITS.maxNamespaces) {
    throw new Error('resource limit');
  }

  const orderedNamespaces: string[] = [];
  const namespaceSet = new Set<string>();
  for (let i = 0; i < rawNamespaces.length; i++) {
    if (!Object.hasOwn(rawNamespaces, i)) throw new Error('invalid input');
    const namespace = validateLabel(
      rawNamespaces[i],
      LOCALE_NAMESPACE_COVERAGE_LIMITS.maxNamespaceLength,
      'invalid namespace',
    );
    if (namespaceSet.has(namespace)) throw new Error('duplicate namespace');
    namespaceSet.add(namespace);
    orderedNamespaces.push(namespace);
  }

  const requiredKeysKeys = Object.keys(rawRequiredKeys);
  for (const key of requiredKeysKeys) {
    if (!namespaceSet.has(key)) throw new Error('invalid input');
  }

  const requiredByNamespace = new Map<string, readonly (readonly string[])[]>();
  for (const namespace of orderedNamespaces) {
    const rawPaths = readDataProperty(rawRequiredKeys, namespace);
    if (!Array.isArray(rawPaths)) throw new Error('invalid input');
    requiredByNamespace.set(namespace, rawPaths as readonly (readonly string[])[]);
  }

  const sourceIndex = indexResources(readDataProperty(input, 'sourceResources'));
  const targetIndex = indexResources(readDataProperty(input, 'targetResources'));

  const prefix = readDataProperty(interpolation, 'prefix');
  const suffix = readDataProperty(interpolation, 'suffix');
  if (typeof prefix !== 'string' || typeof suffix !== 'string') {
    throw new Error('invalid input');
  }

  const summaries: LocaleNamespaceComparisonSummary[] = [];
  const diagnostics: LocaleNamespaceDiagnostic[] = [];
  let resourceValidatorVersion = LOCALE_NAMESPACE_COVERAGE_VERSION;

  function append(diagnostic: LocaleNamespaceDiagnostic): void {
    if (diagnostics.length >= LOCALE_NAMESPACE_COVERAGE_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  }

  for (const namespace of orderedNamespaces) {
    const source = sourceIndex.get(namespace);
    const target = targetIndex.get(namespace);

    if (!source) {
      const code = sourceNamespacesComplete
        ? 'missing-source-namespace'
        : 'unknown-source-namespace';
      summaries.push({
        namespace,
        status: code,
        ...(target ? { targetFile: target.file } : {}),
      });
      append({
        code,
        namespace,
        ...(target ? { targetFile: target.file } : {}),
      });
      continue;
    }

    if (!target) {
      const code = targetNamespacesComplete ? 'missing-namespace' : 'unknown-namespace';
      summaries.push({
        namespace,
        status: code,
        sourceFile: source.file,
      });
      append({
        code,
        namespace,
        sourceFile: source.file,
      });
      continue;
    }

    const result = compareLocaleResources({
      file: target.file,
      source: source.tree,
      target: target.tree,
      requiredKeys: requiredByNamespace.get(namespace)!,
      sourceComplete: source.complete,
      targetComplete: target.complete,
      interpolation: { prefix, suffix },
    });
    resourceValidatorVersion = result.validatorVersion;

    summaries.push({
      namespace,
      status: 'compared',
      sourceFile: source.file,
      targetFile: target.file,
      validatorVersion: result.validatorVersion,
    });

    for (const diagnostic of result.diagnostics) {
      append({
        code: diagnostic.code,
        namespace,
        sourceFile: source.file,
        targetFile: target.file,
        path: diagnostic.path,
        ...(diagnostic.variable !== undefined ? { variable: diagnostic.variable } : {}),
        ...(diagnostic.escaping !== undefined ? { escaping: diagnostic.escaping } : {}),
      });
    }
  }

  return {
    validatorVersion: LOCALE_NAMESPACE_COVERAGE_VERSION,
    evidenceLevel: 'static_tool',
    resourceValidatorVersion,
    namespaces: summaries,
    diagnostics,
  };
}
