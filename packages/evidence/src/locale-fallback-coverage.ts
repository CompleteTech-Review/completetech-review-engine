/** Offline required-key coverage over an explicit i18next locale fallback chain. */

import { compareLocaleResources } from './locale-resource-validation.js';

export const LOCALE_FALLBACK_COVERAGE_VERSION = '1.0.0';
export const LOCALE_FALLBACK_COVERAGE_MAX_DIAGNOSTICS = 20_000;

export interface LocaleFallbackResource {
  readonly locale: string;
  readonly tree: unknown;
  readonly complete: boolean;
}

export interface LocaleFallbackCoverageInput {
  readonly locales: readonly LocaleFallbackResource[];
  readonly requiredKeys: readonly (readonly string[])[];
  readonly interpolation: { readonly prefix: string; readonly suffix: string };
}

export type LocaleFallbackStatus = 'primary-hit' | 'fallback-hit' | 'missing' | 'unknown';
export type LocaleFallbackDiagnosticCode =
  | 'fallback-only-key'
  | 'missing-key'
  | 'unknown-key'
  | 'missing-variable'
  | 'added-variable'
  | 'unsupported-syntax';

export interface LocaleFallbackResolution {
  readonly path: readonly string[];
  readonly status: LocaleFallbackStatus;
  readonly supplyingLocale?: string;
}

export interface LocaleFallbackDiagnostic {
  readonly code: LocaleFallbackDiagnosticCode;
  readonly path: readonly string[];
  readonly locale?: string;
  readonly supplyingLocale?: string;
  readonly variable?: string;
  readonly escaping?: 'escaped' | 'unescaped';
}

export interface LocaleFallbackCoverageResult {
  readonly validatorVersion: string;
  readonly resolutions: readonly LocaleFallbackResolution[];
  readonly diagnostics: readonly LocaleFallbackDiagnostic[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function readData(obj: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(obj, key);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}

function validateInput(input: LocaleFallbackCoverageInput): {
  locales: LocaleFallbackResource[];
  requiredKeys: (readonly string[])[];
  interpolation: { prefix: string; suffix: string };
} {
  if (!isPlainObject(input) || Object.getOwnPropertySymbols(input).length)
    throw new Error('invalid input');
  const rawLocales = readData(input, 'locales');
  const rawKeys = readData(input, 'requiredKeys');
  const rawInterpolation = readData(input, 'interpolation');
  if (
    !Array.isArray(rawLocales) ||
    rawLocales.length === 0 ||
    rawLocales.length > 32 ||
    !Array.isArray(rawKeys) ||
    !isPlainObject(rawInterpolation) ||
    Object.getOwnPropertySymbols(rawInterpolation).length
  )
    throw new Error('invalid input');
  const locales: LocaleFallbackResource[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawLocales.length; i++) {
    if (!Object.hasOwn(rawLocales, i)) throw new Error('invalid input');
    const item = rawLocales[i];
    if (!isPlainObject(item) || Object.getOwnPropertySymbols(item).length)
      throw new Error('invalid input');
    const locale = readData(item, 'locale');
    const tree = readData(item, 'tree');
    const complete = readData(item, 'complete');
    if (
      typeof locale !== 'string' ||
      !locale.trim() ||
      locale.length > 256 ||
      seen.has(locale) ||
      typeof complete !== 'boolean'
    )
      throw new Error('invalid locale chain');
    seen.add(locale);
    locales.push({ locale, tree, complete });
  }
  if (rawKeys.length > 5000) throw new Error('resource limit');
  const requiredKeys: (readonly string[])[] = [];
  for (let i = 0; i < rawKeys.length; i++) {
    if (!Object.hasOwn(rawKeys, i)) throw new Error('invalid input');
    requiredKeys.push(rawKeys[i] as readonly string[]);
  }
  const prefix = readData(rawInterpolation, 'prefix');
  const suffix = readData(rawInterpolation, 'suffix');
  if (typeof prefix !== 'string' || typeof suffix !== 'string') throw new Error('invalid input');
  return { locales, requiredKeys, interpolation: { prefix, suffix } };
}

export function checkLocaleFallbackCoverage(
  input: LocaleFallbackCoverageInput,
): LocaleFallbackCoverageResult {
  const checked = validateInput(input);
  const unique = new Map<string, readonly string[]>();
  // Delegate path validation and tree bounds to the shared comparator.
  for (const resource of checked.locales) {
    compareLocaleResources({
      file: resource.locale,
      source: resource.tree,
      target: resource.tree,
      requiredKeys: checked.requiredKeys,
      sourceComplete: resource.complete,
      targetComplete: resource.complete,
      interpolation: checked.interpolation,
    });
  }
  for (const path of checked.requiredKeys) unique.set(JSON.stringify(path), [...path]);
  const paths = [...unique.values()].sort((a, b) => {
    const left = JSON.stringify(a),
      right = JSON.stringify(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const resolutions: LocaleFallbackResolution[] = [];
  const diagnostics: LocaleFallbackDiagnostic[] = [];
  function append(diagnostic: LocaleFallbackDiagnostic): void {
    if (diagnostics.length >= LOCALE_FALLBACK_COVERAGE_MAX_DIAGNOSTICS)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  }

  for (const path of paths) {
    let status: LocaleFallbackStatus = 'missing';
    let supplyingLocale: string | undefined;
    let uncertain = false;
    for (let i = 0; i < checked.locales.length; i++) {
      const resource = checked.locales[i]!;
      const result = compareLocaleResources({
        file: resource.locale,
        source: resource.tree,
        target: resource.tree,
        requiredKeys: [path],
        sourceComplete: resource.complete,
        targetComplete: resource.complete,
        interpolation: checked.interpolation,
      });
      const d = result.diagnostics[0];
      if (d?.code === 'unsupported-syntax') {
        status = 'unknown';
        uncertain = true;
        append({ code: 'unsupported-syntax', path, locale: resource.locale });
        break;
      }
      if (d?.code === 'unknown-key') {
        status = 'unknown';
        uncertain = true;
        break;
      }
      if (d?.code === 'missing-key' || d?.code === 'missing-source-key') continue;
      // Missing-source-key cannot occur in a self-comparison; no diagnostic means a string hit.
      status = i === 0 ? 'primary-hit' : 'fallback-hit';
      supplyingLocale = resource.locale;
      break;
    }
    resolutions.push({ path, status, ...(supplyingLocale ? { supplyingLocale } : {}) });
    if (status === 'fallback-hit' && supplyingLocale) {
      append({ code: 'fallback-only-key', path, supplyingLocale });
    } else if (status === 'missing') append({ code: 'missing-key', path });
    else if (uncertain) append({ code: 'unknown-key', path });
  }

  // Compare interpolation signatures when more than one fallback supplies a key.
  // The first proven supplier is the reference; all returned data remains identifiers.
  for (const path of paths) {
    const resolution = resolutions.find(
      (item) => JSON.stringify(item.path) === JSON.stringify(path),
    );
    if (resolution?.status !== 'fallback-hit') continue;
    const suppliers: { locale: string; tree: unknown }[] = [];
    for (let i = 1; i < checked.locales.length; i++) {
      const resource = checked.locales[i]!;
      const result = compareLocaleResources({
        file: resource.locale,
        source: resource.tree,
        target: resource.tree,
        requiredKeys: [path],
        sourceComplete: resource.complete,
        targetComplete: resource.complete,
        interpolation: checked.interpolation,
      });
      if (result.diagnostics.some((item) => item.code === 'unknown-key')) break;
      if (result.diagnostics.length === 0)
        suppliers.push({ locale: resource.locale, tree: resource.tree });
    }
    if (suppliers.length < 2) continue;
    for (const later of suppliers.slice(1)) {
      const result = compareLocaleResources({
        file: later.locale,
        source: suppliers[0]!.tree,
        target: later.tree,
        requiredKeys: [path],
        sourceComplete: true,
        targetComplete: true,
        interpolation: checked.interpolation,
      });
      for (const diagnostic of result.diagnostics) {
        if (
          diagnostic.code === 'missing-variable' ||
          diagnostic.code === 'added-variable' ||
          diagnostic.code === 'unsupported-syntax'
        )
          append({
            code: diagnostic.code,
            path,
            locale: later.locale,
            supplyingLocale: suppliers[0]!.locale,
            ...(diagnostic.variable ? { variable: diagnostic.variable } : {}),
            ...(diagnostic.escaping ? { escaping: diagnostic.escaping } : {}),
          });
      }
    }
  }
  return { validatorVersion: LOCALE_FALLBACK_COVERAGE_VERSION, resolutions, diagnostics };
}
