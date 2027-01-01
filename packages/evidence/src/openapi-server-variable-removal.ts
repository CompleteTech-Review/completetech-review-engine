/** Offline comparator for OpenAPI server URL template variable declaration removals. */
export const OPENAPI_SERVER_VARIABLE_REMOVAL_VERSION = '1.0.0' as const;

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const scopeLevels = ['document', 'path', 'operation'] as const;
const validOrigins = new Set<string>(['executed', 'caller_claimed', 'model_inferred']);

export type OpenApiHttpMethod = (typeof methods)[number];
export type OpenApiServerScopeLevel = (typeof scopeLevels)[number];
export type OpenApiServerVariableSourceOrigin = 'executed' | 'caller_claimed' | 'model_inferred';
export type OpenApiServerVariableEvidenceLevel = 'static_tool' | 'model_inferred';

export interface OpenApiServerVariableSourceAttribution {
  readonly origin: OpenApiServerVariableSourceOrigin;
  readonly tool?: string;
  readonly toolVersion?: string;
  readonly artifactRef?: string;
}

export type OpenApiServerScopeIdentity =
  | { readonly level: 'document' }
  | { readonly level: 'path'; readonly path: string }
  | { readonly level: 'operation'; readonly path: string; readonly method: OpenApiHttpMethod };

export interface OpenApiServerTemplateToken {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

export interface OpenApiServerVariableOccurrence {
  readonly start: number;
  readonly end: number;
}

export interface OpenApiServerVariableEntry {
  readonly serverId: string;
  readonly scope: OpenApiServerScopeIdentity;
  readonly tokens: readonly OpenApiServerTemplateToken[];
  readonly declaredVariables: readonly string[];
  readonly sourceRef?: string;
}

export type OpenApiServerInventory =
  | { readonly status: 'complete'; readonly servers: readonly OpenApiServerVariableEntry[] }
  | { readonly status: 'incomplete' | 'omitted' | 'parse_failed' };

export interface OpenApiServerVariableRemovalInput {
  readonly before: OpenApiServerInventory;
  readonly after: OpenApiServerInventory;
  readonly source: OpenApiServerVariableSourceAttribution;
}

export interface OpenApiServerVariableRemovalDiagnostic {
  readonly code: 'server-variable-declaration-removed';
  readonly serverId: string;
  readonly scope: OpenApiServerScopeIdentity;
  readonly variable: string;
  readonly occurrences: readonly OpenApiServerVariableOccurrence[];
  readonly occurrenceCount: number;
  readonly beforeSourceRef?: string;
  readonly afterSourceRef?: string;
  readonly evidenceLevel: OpenApiServerVariableEvidenceLevel;
}

export interface OpenApiServerVariableRemovalResult {
  readonly validatorVersion: typeof OPENAPI_SERVER_VARIABLE_REMOVAL_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: OpenApiServerVariableEvidenceLevel;
  readonly source: OpenApiServerVariableSourceAttribution;
  readonly status: 'complete' | 'incomplete' | 'inconclusive';
  readonly unavailable: readonly ('before' | 'after')[];
  readonly comparedServers: number;
  readonly diagnostics: readonly OpenApiServerVariableRemovalDiagnostic[];
}

interface NormalizedServerEntry {
  readonly serverId: string;
  readonly scope: OpenApiServerScopeIdentity;
  readonly tokens: readonly OpenApiServerTemplateToken[];
  readonly declaredVariables: ReadonlySet<string>;
  readonly sourceRef?: string;
}

type NormalizedInventory =
  | {
      readonly status: 'complete';
      readonly servers: ReadonlyMap<string, NormalizedServerEntry>;
    }
  | { readonly status: 'incomplete' | 'omitted' | 'parse_failed' }
  | null;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_STRING_LENGTH = 512;
const MAX_KEYS = 1_000;
const VARIABLE_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const PATH_PATTERN = /^\/[A-Za-z0-9_./{}~-]*$/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > MAX_NODES || depth > MAX_DEPTH) throw new Error('invalid or oversized input');
    if (typeof v === 'string') {
      if (v.length > MAX_STRING_LENGTH) throw new Error('invalid or oversized input');
      return;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if ((!record(v) && !Array.isArray(v)) || active.has(v))
      throw new Error('invalid or oversized input');
    active.add(v);
    const keys = Object.keys(v);
    if (
      keys.length > MAX_KEYS ||
      (Array.isArray(v) && (v.length > MAX_KEYS || keys.length !== v.length))
    )
      throw new Error('invalid or oversized input');
    for (const key of keys) {
      if (key.length > MAX_STRING_LENGTH) throw new Error('invalid or oversized input');
      visit((v as Record<string, unknown>)[key], depth + 1);
    }
    active.delete(v);
  }
  visit(value, 0);
}

function validateNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !hasControlChar(value);
}

function normalizeSource(value: unknown): OpenApiServerVariableSourceAttribution {
  if (
    !record(value) ||
    !only(value, ['origin', 'tool', 'toolVersion', 'artifactRef']) ||
    typeof value.origin !== 'string' ||
    !validOrigins.has(value.origin)
  ) {
    throw new Error('invalid or oversized input');
  }
  if (value.tool !== undefined && !validateNonEmptyText(value.tool)) {
    throw new Error('invalid or oversized input');
  }
  if (value.toolVersion !== undefined && !validateNonEmptyText(value.toolVersion)) {
    throw new Error('invalid or oversized input');
  }
  if (value.artifactRef !== undefined && !validateNonEmptyText(value.artifactRef)) {
    throw new Error('invalid or oversized input');
  }
  return {
    origin: value.origin as OpenApiServerVariableSourceOrigin,
    ...(value.tool !== undefined ? { tool: value.tool } : {}),
    ...(value.toolVersion !== undefined ? { toolVersion: value.toolVersion } : {}),
    ...(value.artifactRef !== undefined ? { artifactRef: value.artifactRef } : {}),
  };
}

function normalizeScope(value: unknown): OpenApiServerScopeIdentity | null {
  if (!record(value)) return null;
  if (value.level === 'document') {
    if (!only(value, ['level'])) return null;
    return { level: 'document' };
  }
  if (value.level === 'path') {
    if (!only(value, ['level', 'path'])) return null;
    if (typeof value.path !== 'string' || !PATH_PATTERN.test(value.path)) return null;
    return { level: 'path', path: value.path };
  }
  if (value.level === 'operation') {
    if (!only(value, ['level', 'path', 'method'])) return null;
    if (typeof value.path !== 'string' || !PATH_PATTERN.test(value.path)) return null;
    if (typeof value.method !== 'string' || !methods.includes(value.method as OpenApiHttpMethod))
      return null;
    return {
      level: 'operation',
      path: value.path,
      method: value.method as OpenApiHttpMethod,
    };
  }
  return null;
}

function scopeKey(scope: OpenApiServerScopeIdentity): readonly string[] {
  if (scope.level === 'document') return ['document'];
  if (scope.level === 'path') return ['path', scope.path];
  return ['operation', scope.path, scope.method];
}

function serverEntryKey(scope: OpenApiServerScopeIdentity, serverId: string): string {
  return JSON.stringify([scopeKey(scope), serverId]);
}

function normalizeTokens(value: unknown): readonly OpenApiServerTemplateToken[] | null {
  if (!Array.isArray(value)) return null;
  const parsed: OpenApiServerTemplateToken[] = [];
  for (const item of value) {
    if (
      !record(item) ||
      !only(item, ['name', 'start', 'end']) ||
      typeof item.name !== 'string' ||
      !VARIABLE_NAME_PATTERN.test(item.name) ||
      !Number.isSafeInteger(item.start) ||
      !Number.isSafeInteger(item.end) ||
      (item.start as number) < 0 ||
      (item.end as number) <= (item.start as number)
    ) {
      return null;
    }
    parsed.push({
      name: item.name,
      start: item.start as number,
      end: item.end as number,
    });
  }
  parsed.sort((a, b) => a.start - b.start || a.end - b.end || compareStrings(a.name, b.name));
  for (let i = 1; i < parsed.length; i++) {
    const prev = parsed[i - 1]!;
    const current = parsed[i]!;
    if (current.start < prev.end) return null;
  }
  return parsed;
}

function normalizeDeclaredVariables(value: unknown): ReadonlySet<string> | null {
  if (!Array.isArray(value)) return null;
  const declared = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !VARIABLE_NAME_PATTERN.test(item)) return null;
    if (declared.has(item)) return null;
    declared.add(item);
  }
  return declared;
}

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!record(value)) return null;
  if (
    value.status === 'incomplete' ||
    value.status === 'omitted' ||
    value.status === 'parse_failed'
  ) {
    if (!only(value, ['status'])) return null;
    return { status: value.status };
  }
  if (value.status !== 'complete' || !only(value, ['status', 'servers'])) return null;
  if (!Array.isArray(value.servers)) return null;

  const servers = new Map<string, NormalizedServerEntry>();
  for (const entry of value.servers) {
    if (
      !record(entry) ||
      !only(entry, ['serverId', 'scope', 'tokens', 'declaredVariables', 'sourceRef']) ||
      !validateNonEmptyText(entry.serverId) ||
      (entry.sourceRef !== undefined && !validateNonEmptyText(entry.sourceRef))
    ) {
      return null;
    }
    const scope = normalizeScope(entry.scope);
    const tokens = normalizeTokens(entry.tokens);
    const declaredVariables = normalizeDeclaredVariables(entry.declaredVariables);
    if (!scope || !tokens || !declaredVariables) return null;

    const key = serverEntryKey(scope, entry.serverId);
    if (servers.has(key)) return null;
    servers.set(key, {
      serverId: entry.serverId,
      scope,
      tokens,
      declaredVariables,
      ...(entry.sourceRef !== undefined ? { sourceRef: entry.sourceRef } : {}),
    });
  }
  return { status: 'complete', servers };
}

function compareScopes(a: OpenApiServerScopeIdentity, b: OpenApiServerScopeIdentity): number {
  const levelOrder = scopeLevels.indexOf(a.level) - scopeLevels.indexOf(b.level);
  if (levelOrder !== 0) return levelOrder;
  if (a.level === 'document' || b.level === 'document') return 0;
  const pathOrder = compareStrings(a.path, b.path);
  if (pathOrder !== 0) return pathOrder;
  if (a.level === 'path' || b.level === 'path') return 0;
  return methods.indexOf(a.method) - methods.indexOf(b.method);
}

/**
 * Compares retained normalized OpenAPI server URL template entries to detect variables
 * whose declarations disappeared while placeholder references remain.
 *
 * Placeholder tokens are taken exclusively from normalized inputs; URLs are never
 * parsed, resolved, or contacted. Default values and allowed choices are kept separate.
 */
export function compareOpenApiServerVariableRemovals(
  input: OpenApiServerVariableRemovalInput,
): OpenApiServerVariableRemovalResult {
  bound(input);
  if (!record(input) || !only(input, ['before', 'after', 'source'])) {
    throw new Error('invalid or oversized input');
  }
  const source = normalizeSource(input.source);
  const evidenceLevel: OpenApiServerVariableEvidenceLevel =
    source.origin === 'model_inferred' ? 'model_inferred' : 'static_tool';

  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  if (!before || !after) {
    return {
      validatorVersion: OPENAPI_SERVER_VARIABLE_REMOVAL_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel,
      source,
      status: 'inconclusive',
      unavailable: [],
      comparedServers: 0,
      diagnostics: [],
    };
  }

  const unavailable: ('before' | 'after')[] = [];
  if (before.status !== 'complete') unavailable.push('before');
  if (after.status !== 'complete') unavailable.push('after');
  if (unavailable.length > 0 || before.status !== 'complete' || after.status !== 'complete') {
    return {
      validatorVersion: OPENAPI_SERVER_VARIABLE_REMOVAL_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel,
      source,
      status: 'incomplete',
      unavailable,
      comparedServers: 0,
      diagnostics: [],
    };
  }

  let comparedServers = 0;
  const diagnostics: OpenApiServerVariableRemovalDiagnostic[] = [];

  for (const [key, beforeServer] of before.servers) {
    const afterServer = after.servers.get(key);
    if (!afterServer) continue;
    comparedServers += 1;

    const occurrencesByVariable = new Map<string, OpenApiServerVariableOccurrence[]>();
    for (const token of afterServer.tokens) {
      const existing = occurrencesByVariable.get(token.name);
      const occurrence: OpenApiServerVariableOccurrence = {
        start: token.start,
        end: token.end,
      };
      if (existing) {
        existing.push(occurrence);
      } else {
        occurrencesByVariable.set(token.name, [occurrence]);
      }
    }

    for (const [variable, occurrences] of occurrencesByVariable) {
      if (
        beforeServer.declaredVariables.has(variable) &&
        !afterServer.declaredVariables.has(variable)
      ) {
        diagnostics.push({
          code: 'server-variable-declaration-removed',
          serverId: afterServer.serverId,
          scope: afterServer.scope,
          variable,
          occurrences,
          occurrenceCount: occurrences.length,
          ...(beforeServer.sourceRef !== undefined
            ? { beforeSourceRef: beforeServer.sourceRef }
            : {}),
          ...(afterServer.sourceRef !== undefined ? { afterSourceRef: afterServer.sourceRef } : {}),
          evidenceLevel,
        });
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareScopes(a.scope, b.scope) ||
      compareStrings(a.serverId, b.serverId) ||
      compareStrings(a.variable, b.variable),
  );

  return {
    validatorVersion: OPENAPI_SERVER_VARIABLE_REMOVAL_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel,
    source,
    status: 'complete',
    unavailable: [],
    comparedServers,
    diagnostics,
  };
}
