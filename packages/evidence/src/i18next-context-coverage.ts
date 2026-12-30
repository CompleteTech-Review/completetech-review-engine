/** Offline check of explicit i18next context requirements against caller-resolved keys. */

export const I18NEXT_CONTEXT_COVERAGE_VERSION = '1.0.0';

export const I18NEXT_CONTEXT_COVERAGE_LIMITS = {
  maxRequirements: 5_000,
  maxNamespaces: 500,
  maxKeysPerNamespace: 20_000,
  maxStringLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface I18nextContextRequirement {
  readonly namespace: string;
  readonly baseKey: string;
  /** Omit to check the base key itself; no context names are inferred. */
  readonly context?: string;
  /** Exact key in the namespace, already resolved by the caller. */
  readonly resourceKey: string;
}

export interface I18nextContextNamespaceInventory {
  readonly namespace: string;
  readonly complete: boolean;
  /** Exact keys present in this namespace. Keys are opaque strings; periods are literal. */
  readonly keys: readonly string[];
}

export interface I18nextContextCoverageInput {
  readonly file: string;
  readonly requirements: readonly I18nextContextRequirement[];
  readonly target: readonly I18nextContextNamespaceInventory[];
}

export type I18nextContextDiagnosticCode =
  'missing-context-variant' | 'unknown-context-variant' | 'ambiguous-key-mapping';

export interface I18nextContextDiagnostic {
  readonly code: I18nextContextDiagnosticCode;
  readonly namespace?: string;
  readonly baseKey?: string;
  readonly context?: string;
  readonly resourceKey: string;
}

export interface I18nextContextCoverageResult {
  readonly file: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextContextDiagnostic[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function denseArray(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function boundedString(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > I18NEXT_CONTEXT_COVERAGE_LIMITS.maxStringLength)
    throw new Error('resource limit');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

interface Requirement extends I18nextContextRequirement {
  readonly identity: string;
}

function normalizeRequirements(raw: unknown): Requirement[] {
  denseArray(raw);
  if (raw.length > I18NEXT_CONTEXT_COVERAGE_LIMITS.maxRequirements)
    throw new Error('resource limit');
  const unique = new Map<string, Requirement>();
  let characters = 0;
  for (const item of raw) {
    if (!isPlainObject(item)) throw new Error('invalid input');
    const namespace = boundedString(item.namespace);
    const baseKey = boundedString(item.baseKey, true);
    const resourceKey = boundedString(item.resourceKey, true);
    const context = item.context === undefined ? undefined : boundedString(item.context, true);
    characters += namespace.length + baseKey.length + resourceKey.length + (context?.length ?? 0);
    if (characters > I18NEXT_CONTEXT_COVERAGE_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    const identity = JSON.stringify([namespace, baseKey, context ?? null, resourceKey]);
    unique.set(identity, {
      namespace,
      baseKey,
      resourceKey,
      ...(context !== undefined ? { context } : {}),
      identity,
    });
  }
  return [...unique.values()];
}

function normalizeTarget(raw: unknown): Map<string, { complete: boolean; keys: Set<string> }> {
  denseArray(raw);
  if (raw.length > I18NEXT_CONTEXT_COVERAGE_LIMITS.maxNamespaces) throw new Error('resource limit');
  const result = new Map<string, { complete: boolean; keys: Set<string> }>();
  let characters = 0;
  for (const item of raw) {
    if (!isPlainObject(item)) throw new Error('invalid input');
    const namespace = boundedString(item.namespace);
    if (typeof item.complete !== 'boolean') throw new Error('invalid input');
    denseArray(item.keys);
    if (item.keys.length > I18NEXT_CONTEXT_COVERAGE_LIMITS.maxKeysPerNamespace)
      throw new Error('resource limit');
    if (result.has(namespace)) throw new Error('duplicate namespace');
    const keys = new Set<string>();
    for (const rawKey of item.keys) {
      const key = boundedString(rawKey, true);
      characters += key.length;
      if (characters > I18NEXT_CONTEXT_COVERAGE_LIMITS.maxTotalCharacters)
        throw new Error('resource limit');
      keys.add(key);
    }
    result.set(namespace, { complete: item.complete, keys });
  }
  return result;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function checkI18nextContextCoverage(
  input: I18nextContextCoverageInput,
): I18nextContextCoverageResult {
  if (!isPlainObject(input)) throw new Error('invalid input');
  const file = boundedString(input.file);
  const requirements = normalizeRequirements(input.requirements);
  const target = normalizeTarget(input.target);
  const identitiesByNamespaceKey = new Map<string, Set<string>>();
  for (const requirement of requirements) {
    const mapping = JSON.stringify([requirement.namespace, requirement.resourceKey]);
    const identities = identitiesByNamespaceKey.get(mapping) ?? new Set<string>();
    identities.add(JSON.stringify([requirement.baseKey, requirement.context ?? null]));
    identitiesByNamespaceKey.set(mapping, identities);
  }
  const ambiguous = new Set(
    [...identitiesByNamespaceKey]
      .filter(([, identities]) => identities.size > 1)
      .map(([mapping]) => mapping),
  );
  const diagnostics: I18nextContextDiagnostic[] = [];
  let inconclusive = false;
  const append = (diagnostic: I18nextContextDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_CONTEXT_COVERAGE_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };

  const ambiguousMappings = [...ambiguous].map(
    (mapping) => JSON.parse(mapping) as [string, string],
  );
  ambiguousMappings.sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1]));
  for (const [namespace, resourceKey] of ambiguousMappings) {
    inconclusive = true;
    append({ code: 'ambiguous-key-mapping', namespace, resourceKey });
  }

  requirements.sort(
    (a, b) =>
      compare(a.namespace, b.namespace) ||
      compare(a.baseKey, b.baseKey) ||
      compare(a.context ?? '', b.context ?? '') ||
      compare(a.resourceKey, b.resourceKey),
  );
  for (const requirement of requirements) {
    const mapping = JSON.stringify([requirement.namespace, requirement.resourceKey]);
    if (ambiguous.has(mapping)) continue;
    const namespace = target.get(requirement.namespace);
    if (namespace?.keys.has(requirement.resourceKey)) continue;
    const details = {
      namespace: requirement.namespace,
      baseKey: requirement.baseKey,
      ...(requirement.context !== undefined ? { context: requirement.context } : {}),
      resourceKey: requirement.resourceKey,
    };
    if (namespace?.complete) append({ code: 'missing-context-variant', ...details });
    else {
      inconclusive = true;
      append({ code: 'unknown-context-variant', ...details });
    }
  }

  return {
    file,
    validatorVersion: I18NEXT_CONTEXT_COVERAGE_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
