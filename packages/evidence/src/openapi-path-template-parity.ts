/** An offline parity check between templated OpenAPI paths and effective path parameters. */
export const OPENAPI_PATH_TEMPLATE_PARITY_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const locations = ['query', 'header', 'path', 'cookie'] as const;
const namePattern = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const pathPattern = /^\/[A-Za-z0-9_./{}~-]*$/;

type Method = (typeof methods)[number];
type Location = (typeof locations)[number];
type Parameter = { name: string; in: Location; required: boolean };
type Operation = {
  path: string;
  method: Method;
  placeholders: readonly string[];
  parameters: Map<string, Parameter>;
};

export type OpenApiPathTemplateParityIssue =
  'missing-path-parameter' | 'stray-path-parameter' | 'optional-path-parameter';

export type OpenApiPathTemplateParityChange = 'added' | 'unchanged' | 'resolved';

type Finding = {
  path: string;
  method: Method;
  name: string;
  issue: OpenApiPathTemplateParityIssue;
  evidenceLevel: 'static_tool';
};

export type OpenApiPathTemplateParityDiagnostic =
  | { code: 'inconclusive' }
  | (Finding & {
      code: 'path-template-parity-issue';
      change: OpenApiPathTemplateParityChange;
    });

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

// Traverse ignored and unsupported data too, bounding work and refusing non-JSON graphs.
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

function extractPlaceholders(path: string): readonly string[] | null {
  if (!pathPattern.test(path)) return null;
  const seen = new Set<string>();
  for (let i = 0; i < path.length; i++) {
    const ch = path[i];
    if (ch === '}') return null;
    if (ch === '{') {
      const end = path.indexOf('}', i + 1);
      if (end === -1) return null;
      const name = path.slice(i + 1, end);
      if (name.includes('{') || !namePattern.test(name) || seen.has(name)) return null;
      seen.add(name);
      i = end;
    }
  }
  return [...seen].sort(compareStrings);
}

function identity(location: Location, name: string): string {
  return JSON.stringify([location, location === 'header' ? name.toLowerCase() : name]);
}

function parameters(value: unknown): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const entry of value) {
    if (
      !record(entry) ||
      !only(entry, ['name', 'in', 'required', 'schema']) ||
      (entry.schema !== undefined && !record(entry.schema)) ||
      typeof entry.name !== 'string' ||
      !namePattern.test(entry.name) ||
      typeof entry.in !== 'string' ||
      !locations.includes(entry.in as Location) ||
      (entry.required !== undefined && typeof entry.required !== 'boolean')
    )
      return null;
    const location = entry.in as Location;
    if (
      location === 'header' &&
      ['accept', 'content-type', 'authorization'].includes(entry.name.toLowerCase())
    )
      continue;
    const parameter: Parameter = {
      name: entry.name,
      in: location,
      required: entry.required === true,
    };
    const key = identity(parameter.in, parameter.name);
    if (result.has(key)) return null;
    result.set(key, parameter);
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Operation>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const placeholders = extractPlaceholders(path);
    const item = value.paths[path];
    if (!placeholders || !record(item) || !only(item, ['parameters', ...methods])) return null;
    const inherited = parameters(item.parameters);
    if (!inherited) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const local = parameters(op.parameters);
      if (!local) return null;
      const effective = new Map(inherited);
      for (const [key, parameter] of local) effective.set(key, parameter);
      result.set(JSON.stringify([path, method]), {
        path,
        method,
        placeholders,
        parameters: effective,
      });
    }
  }
  return result;
}

function inventory(operations: Map<string, Operation>): Map<string, Finding> {
  const findings = new Map<string, Finding>();
  const add = (
    path: string,
    method: Method,
    name: string,
    issue: OpenApiPathTemplateParityIssue,
  ) => {
    const key = JSON.stringify([path, method, issue, name]);
    findings.set(key, { path, method, name, issue, evidenceLevel: 'static_tool' });
  };
  for (const operation of operations.values()) {
    const placeholderSet = new Set(operation.placeholders);
    const pathParameters = new Map<string, Parameter>();
    for (const parameter of operation.parameters.values()) {
      if (parameter.in === 'path') pathParameters.set(parameter.name, parameter);
    }
    for (const name of operation.placeholders) {
      const declared = pathParameters.get(name);
      if (!declared) {
        add(operation.path, operation.method, name, 'missing-path-parameter');
      } else if (!declared.required) {
        add(operation.path, operation.method, name, 'optional-path-parameter');
      }
    }
    for (const [name, parameter] of pathParameters) {
      if (!placeholderSet.has(name)) {
        add(operation.path, operation.method, name, 'stray-path-parameter');
        if (!parameter.required) {
          add(operation.path, operation.method, name, 'optional-path-parameter');
        }
      }
    }
  }
  return findings;
}

function compareFindings(a: Finding, b: Finding): number {
  return (
    compareStrings(a.path, b.path) ||
    compareStrings(a.method, b.method) ||
    compareStrings(a.issue, b.issue) ||
    compareStrings(a.name, b.name)
  );
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_PATH_TEMPLATE_PARITY_VERSION;
  status: 'inconclusive';
  diagnostics: readonly OpenApiPathTemplateParityDiagnostic[];
} {
  return {
    validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Compares complete base and head path-template parity inventories for decoded OpenAPI documents. */
export function compareOpenApiPathTemplateParity(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_PATH_TEMPLATE_PARITY_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly OpenApiPathTemplateParityDiagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const baseFindings = inventory(oldOperations);
  const headFindings = inventory(newOperations);
  const allKeys = new Set([...baseFindings.keys(), ...headFindings.keys()]);
  const diagnostics: Extract<
    OpenApiPathTemplateParityDiagnostic,
    { code: 'path-template-parity-issue' }
  >[] = [];
  for (const key of allKeys) {
    const inBase = baseFindings.get(key);
    const inHead = headFindings.get(key);
    const finding = inHead ?? inBase;
    if (!finding) continue;
    const change: OpenApiPathTemplateParityChange = inBase
      ? inHead
        ? 'unchanged'
        : 'resolved'
      : 'added';
    diagnostics.push({
      code: 'path-template-parity-issue',
      change,
      ...finding,
    });
  }
  diagnostics.sort(compareFindings);
  return {
    validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
    status: 'complete',
    diagnostics,
  };
}
