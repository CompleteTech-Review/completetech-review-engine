/** A narrow comparison of tagged inline oneOf JSON response alternatives. */
export const OPENAPI_RESPONSE_ALTERNATIVES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Alternatives = { tag: string; values: readonly string[] };
type ResponseLocation = Map<string, Alternatives | null>;
type Operation = { path: string; method: Method; responses: Map<string, ResponseLocation> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'added-response-alternative';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      tag: string;
      addedTags: readonly string[];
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

function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 16) throw new Error('invalid or oversized input');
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

function branchTag(branch: unknown): Map<string, string> | null {
  if (
    !record(branch) ||
    !only(branch, [
      'type',
      'properties',
      'required',
      'description',
      'title',
      'additionalProperties',
    ])
  )
    return null;
  if (branch.type !== 'object' || !record(branch.properties) || !Array.isArray(branch.required))
    return null;
  const required = new Set<string>();
  for (const name of branch.required) {
    if (typeof name !== 'string' || required.has(name)) return null;
    required.add(name);
  }
  if (branch.description !== undefined && typeof branch.description !== 'string') return null;
  if (branch.title !== undefined && typeof branch.title !== 'string') return null;
  if (branch.additionalProperties !== undefined && typeof branch.additionalProperties !== 'boolean')
    return null;
  const tags = new Map<string, string>();
  for (const name of required) {
    const schema = branch.properties[name];
    if (
      !record(schema) ||
      !only(schema, ['type', 'enum']) ||
      schema.type !== 'string' ||
      !Array.isArray(schema.enum) ||
      schema.enum.length !== 1 ||
      typeof schema.enum[0] !== 'string'
    )
      continue;
    tags.set(name, schema.enum[0]);
  }
  return tags;
}

function alternatives(schema: unknown): Alternatives | null | undefined {
  if (!record(schema)) return undefined;
  if (!Object.hasOwn(schema, 'oneOf')) return null;
  if (
    !only(schema, ['type', 'oneOf', 'discriminator', 'description', 'title']) ||
    schema.type !== 'object' ||
    !Array.isArray(schema.oneOf) ||
    schema.oneOf.length < 1
  )
    return undefined;
  if (schema.description !== undefined && typeof schema.description !== 'string') return undefined;
  if (schema.title !== undefined && typeof schema.title !== 'string') return undefined;
  if (schema.discriminator !== undefined) {
    if (
      !record(schema.discriminator) ||
      !only(schema.discriminator, ['propertyName']) ||
      typeof schema.discriminator.propertyName !== 'string'
    )
      return undefined;
  }
  const branches = schema.oneOf.map(branchTag);
  if (branches.some((item) => item === null)) return undefined;
  const first = branches[0]!;
  const candidates = [...first.keys()].filter((name) => branches.every((item) => item!.has(name)));
  if (candidates.length !== 1) return undefined;
  const tag = candidates[0]!;
  if (
    schema.discriminator !== undefined &&
    (schema.discriminator as Record<string, unknown>).propertyName !== tag
  )
    return undefined;
  const values = branches.map((item) => item!.get(tag)!);
  if (new Set(values).size !== values.length) return undefined;
  return { tag, values: values.sort(compareStrings) };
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
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        !record(op.responses)
      )
        return null;
      const responses = new Map<string, ResponseLocation>();
      for (const status of Object.keys(op.responses).sort(compareStrings)) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = op.responses[status];
        if (
          !record(response) ||
          !only(response, ['description', 'content', 'headers', 'links']) ||
          !record(response.content)
        )
          return null;
        const mediaResults: ResponseLocation = new Map();
        for (const mediaName of Object.keys(response.content).sort(compareStrings)) {
          if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaName)) return null;
          const key = mediaName.toLowerCase();
          if (mediaResults.has(key)) return null;
          const media = response.content[mediaName];
          if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding']))
            return null;
          const parsed = alternatives(media.schema);
          if (parsed === undefined) return null;
          mediaResults.set(key, parsed);
        }
        responses.set(status, mediaResults);
      }
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_ALTERNATIVES_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_ALTERNATIVES_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Reports added tag values for retained inline tagged oneOf response alternatives. */
export function compareOpenApiResponseAlternatives(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_ALTERNATIVES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOp] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [status, oldMedia] of oldOp.responses) {
      const newMedia = current.responses.get(status);
      if (!newMedia) continue;
      for (const [mediaType, oldAlternatives] of oldMedia) {
        const newAlternatives = newMedia.get(mediaType);
        if (!oldAlternatives || !newAlternatives) continue;
        if (oldAlternatives.tag !== newAlternatives.tag) return inconclusive();
        const oldValues = new Set(oldAlternatives.values);
        const addedTags = newAlternatives.values.filter((tag) => !oldValues.has(tag));
        if (addedTags.length)
          diagnostics.push({
            code: 'added-response-alternative',
            path: oldOp.path,
            method: oldOp.method,
            status,
            mediaType,
            tag: oldAlternatives.tag,
            addedTags,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_ALTERNATIVES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
