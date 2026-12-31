/** Offline comparison of OpenAPI Paths Objects in decoded 3.0 and 3.1 documents. */
export const OPENAPI_PATH_SHADOWING_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Segment = string | null; // null matches exactly one nonempty segment
type PathItem = { path: string; segments: Segment[]; methods: Method[] };
type Inventory = { literals: Map<string, PathItem>; templates: Map<string, PathItem> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'path-shadowed';
      templatePath: string;
      literalPath: string;
      method: Method;
      literalMethod: 'present' | 'missing';
      evidenceLevel: 'static_tool';
    };

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function invalid(): never {
  throw new Error('invalid or oversized input');
}

// Check both documents in full, including data outside the path inventory.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 12) invalid();
    if (typeof v === 'string') {
      if (v.length > 512) invalid();
      return;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if ((!record(v) && !Array.isArray(v)) || active.has(v)) invalid();
    const keys = Reflect.ownKeys(v);
    if (Array.isArray(v)) {
      if (v.length > 1000 || keys.length !== v.length + 1) invalid();
    } else if (keys.length > 1000) invalid();
    active.add(v);
    for (const [index, key] of keys.entries()) {
      if (typeof key !== 'string' || key.length > 512) invalid();
      if (Array.isArray(v)) {
        if (key === 'length') continue;
        if (key !== String(index)) invalid();
      }
      const property = Object.getOwnPropertyDescriptor(v, key);
      if (!property?.enumerable || !('value' in property)) invalid();
      visit(property.value, depth + 1);
    }
    active.delete(v);
  }
  visit(value, 0);
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function validateParameters(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  const seen = new Set<string>();
  for (const p of value) {
    if (
      !record(p) ||
      !only(p, ['name', 'in', 'required', 'schema']) ||
      (p.schema !== undefined && !record(p.schema)) ||
      typeof p.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(p.name) ||
      typeof p.in !== 'string' ||
      !['query', 'header', 'path', 'cookie'].includes(p.in) ||
      (p.required !== undefined && typeof p.required !== 'boolean') ||
      (p.in === 'path' && p.required !== true)
    )
      return false;
    const nameKey = p.in === 'header' ? p.name.toLowerCase() : p.name;
    if (p.in === 'header' && ['accept', 'content-type', 'authorization'].includes(nameKey))
      continue;
    const key = JSON.stringify([p.in, nameKey]);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function parsePath(path: string): Segment[] | null {
  if (!path.startsWith('/')) return null;
  const parts = path.slice(1).split('/');
  const names = new Set<string>();
  const segments: Segment[] = [];
  for (const [index, part] of parts.entries()) {
    if (part === '' && index === parts.length - 1) {
      segments.push(''); // Preserve the root and a final slash.
    } else if (/^[A-Za-z0-9._~-]+$/.test(part) && part !== '.' && part !== '..') {
      segments.push(part);
    } else {
      if (!/^\{[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}\}$/.test(part) || names.has(part)) return null;
      names.add(part);
      segments.push(null);
    }
  }
  return segments;
}

// A conflict at any literal position rules out a shared concrete path.
function overlaps(a: Segment[], b: Segment[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((left, index) => {
    const right = b[index];
    if (left === '' || right === '') return left === right;
    return left === null || right === null || left === right;
  });
}

function extract(value: unknown): Inventory | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const literals = new Map<string, PathItem>();
  const templates = new Map<string, PathItem>();
  for (const path of Object.keys(value.paths).sort()) {
    const segments = parsePath(path);
    const item = value.paths[path];
    if (
      !segments ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      !validateParameters(item.parameters)
    )
      return null;
    const declared = methods.filter((method) => Object.hasOwn(item, method));
    for (const method of declared) {
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        !validateParameters(op.parameters) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
    }
    const entry = { path, segments, methods: declared };
    if (segments.includes(null)) {
      // Path selection precedes method lookup, even for disjoint method sets.
      for (const other of templates.values()) {
        if (overlaps(segments, other.segments)) return null;
      }
      templates.set(path, entry);
    } else {
      literals.set(path, entry);
    }
  }
  return { literals, templates };
}

/** Reports specification-level overlap only. The new literal is the concrete witness. */
export function compareOpenApiPathShadowing(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_PATH_SHADOWING_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const previous = extract(before);
  const current = extract(after);
  if (!previous || !current) {
    return {
      validatorVersion: OPENAPI_PATH_SHADOWING_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: Diagnostic[] = [];
  const templates = [...previous.templates.values()];
  for (const literal of current.literals.values()) {
    if (previous.literals.has(literal.path)) continue;
    // Inventory validation guarantees at most one match.
    const template = templates.find((item) => overlaps(item.segments, literal.segments));
    if (!template) continue;
    const retained = current.templates.get(template.path);
    if (!retained) continue;
    for (const method of template.methods) {
      if (!retained.methods.includes(method)) continue;
      diagnostics.push({
        code: 'path-shadowed',
        templatePath: template.path,
        literalPath: literal.path,
        method,
        literalMethod: literal.methods.includes(method) ? 'present' : 'missing',
        evidenceLevel: 'static_tool',
      });
    }
  }
  return { validatorVersion: OPENAPI_PATH_SHADOWING_VERSION, status: 'complete', diagnostics };
}
