/** A narrow comparison of removed URL variable enum choices on retained OpenAPI server templates. */
export const OPENAPI_SERVER_VARIABLE_CHOICES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const VARIABLE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
type Method = (typeof methods)[number];
type Scope =
  | { kind: 'document' }
  | { kind: 'path'; path: string }
  | { kind: 'operation'; path: string; method: Method };
type Variable = { enumValues: readonly string[] | null };
type ServerMap = Map<string, Map<string, Variable>>;
type ScopedServers = { key: string; scope: Scope; servers: ServerMap };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-server-variable-choices';
      scope: Scope;
      variable: string;
      beforeCount: number;
      afterCount: number;
      removedCount: number;
      evidenceLevel: 'static_tool';
    };

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Traverse even ignored/unsupported data, bounding work and refusing non-JSON graphs.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 12) throw new Error('invalid or oversized input');
    if (typeof v === 'string') {
      if (v.length > 512) throw new Error('invalid or oversized input');
      return;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if ((!record(v) && !Array.isArray(v)) || active.has(v))
      throw new Error('invalid or oversized input');
    active.add(v);
    const keys = Object.keys(v);
    if (keys.length > 1000 || (Array.isArray(v) && (v.length > 1000 || keys.length !== v.length)))
      throw new Error('invalid or oversized input');
    for (const key of keys) {
      if (key.length > 512) throw new Error('invalid or oversized input');
      visit((v as Record<string, unknown>)[key], depth + 1);
    }
    active.delete(v);
  }
  visit(value, 0);
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function extractPlaceholders(url: string): string[] | null {
  const names: string[] = [];
  let index = 0;
  while (index < url.length) {
    const ch = url[index];
    if (ch === '}') return null;
    if (ch === '{') {
      const end = url.indexOf('}', index + 1);
      if (end === -1) return null;
      const name = url.slice(index + 1, end);
      if (!VARIABLE_NAME.test(name)) return null;
      names.push(name);
      index = end + 1;
      continue;
    }
    index += 1;
  }
  return names;
}

function extractVariables(value: unknown): Map<string, Variable> | null {
  if (value === undefined) return new Map();
  if (!record(value)) return null;
  const result = new Map<string, Variable>();
  for (const name of Object.keys(value).sort(compareStrings)) {
    if (!VARIABLE_NAME.test(name)) return null;
    const entry = value[name];
    if (
      !record(entry) ||
      !only(entry, ['enum', 'default', 'description']) ||
      typeof entry.default !== 'string' ||
      (entry.description !== undefined && typeof entry.description !== 'string')
    )
      return null;
    let enumValues: readonly string[] | null = null;
    if (Object.hasOwn(entry, 'enum')) {
      if (!Array.isArray(entry.enum) || entry.enum.length === 0) return null;
      const seen = new Set<string>();
      for (const item of entry.enum) {
        if (typeof item !== 'string' || seen.has(item)) return null;
        seen.add(item);
      }
      if (!seen.has(entry.default)) return null;
      enumValues = [...seen].sort(compareStrings);
    }
    result.set(name, { enumValues });
  }
  return result;
}

function extractServers(value: unknown): ServerMap | null {
  if (!Array.isArray(value)) return null;
  const result: ServerMap = new Map();
  for (const entry of value) {
    if (
      !record(entry) ||
      !only(entry, ['url', 'description', 'variables']) ||
      typeof entry.url !== 'string' ||
      entry.url.length === 0 ||
      (entry.description !== undefined && typeof entry.description !== 'string')
    )
      return null;
    if (result.has(entry.url)) return null;
    const placeholders = extractPlaceholders(entry.url);
    if (!placeholders) return null;
    const variables = extractVariables(entry.variables);
    if (!variables) return null;
    for (const name of placeholders) {
      if (!variables.has(name)) return null;
    }
    result.set(entry.url, variables);
  }
  return result;
}

function extract(value: unknown): Map<string, ScopedServers> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'servers', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;

  const result = new Map<string, ScopedServers>();
  if (Object.hasOwn(value, 'servers')) {
    const docServers = extractServers(value.servers);
    if (!docServers) return null;
    const key = JSON.stringify(['document']);
    result.set(key, { key, scope: { kind: 'document' }, servers: docServers });
  }

  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['servers', 'parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    )
      return null;

    if (Object.hasOwn(item, 'servers')) {
      const pathServers = extractServers(item.servers);
      if (!pathServers) return null;
      const key = JSON.stringify(['path', path]);
      result.set(key, { key, scope: { kind: 'path', path }, servers: pathServers });
    }

    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['servers', 'parameters', 'operationId', 'responses', 'requestBody']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.responses !== undefined && !record(operation.responses)) ||
        (operation.requestBody !== undefined && !record(operation.requestBody)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      )
        return null;

      if (Object.hasOwn(operation, 'servers')) {
        const opServers = extractServers(operation.servers);
        if (!opServers) return null;
        const key = JSON.stringify(['operation', path, method]);
        result.set(key, { key, scope: { kind: 'operation', path, method }, servers: opServers });
      }
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_SERVER_VARIABLE_CHOICES_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_SERVER_VARIABLE_CHOICES_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Reports removed enum alternatives on retained OpenAPI server URL template variables. */
export function compareOpenApiServerVariableChoices(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_SERVER_VARIABLE_CHOICES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldScopes = extract(before);
  const newScopes = extract(after);
  if (!oldScopes || !newScopes) return inconclusive();

  const diagnostics: Diagnostic[] = [];
  for (const [scopeKey, oldScoped] of oldScopes) {
    const newScoped = newScopes.get(scopeKey);
    if (!newScoped) continue;
    const sortedTemplates = [...oldScoped.servers].sort(([a], [b]) => compareStrings(a, b));
    for (const [url, oldVariables] of sortedTemplates) {
      const newVariables = newScoped.servers.get(url);
      if (!newVariables) continue;
      for (const [variable, oldVariable] of oldVariables) {
        const newVariable = newVariables.get(variable);
        if (!newVariable || !oldVariable.enumValues || !newVariable.enumValues) continue;
        const retained = new Set(newVariable.enumValues);
        const removedCount = oldVariable.enumValues.filter((value) => !retained.has(value)).length;
        if (removedCount > 0) {
          diagnostics.push({
            code: 'removed-server-variable-choices',
            scope: oldScoped.scope,
            variable,
            beforeCount: oldVariable.enumValues.length,
            afterCount: newVariable.enumValues.length,
            removedCount,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }

  return {
    validatorVersion: OPENAPI_SERVER_VARIABLE_CHOICES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
