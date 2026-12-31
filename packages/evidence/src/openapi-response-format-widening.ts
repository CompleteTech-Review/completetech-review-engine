/** A narrow comparison of declared formats on retained inline JSON response string properties. */
export const OPENAPI_RESPONSE_FORMAT_WIDENING_VERSION = '1.0.0';

const MAX_DIAGNOSTICS = 1000;
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type FormatMap = Map<string, string | null>;
type Operation = {
  path: string;
  method: Method;
  responses: Map<string, { mediaType: string; properties: FormatMap }>;
};

const REMOVED_FORMAT_NOTE =
  'Format annotation removed; clients that validate formats may accept wider string values, though not every client enforces format annotations.';
const REPLACED_FORMAT_NOTE =
  'Format annotation replaced; clients that validate formats may reject or reinterpret values, though not every client enforces format annotations.';

type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-response-property-format';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      property: string;
      beforeFormat: string;
      afterFormat: null;
      note: string;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'replaced-response-property-format';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      property: string;
      beforeFormat: string;
      afterFormat: string;
      note: string;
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

function hasUnsupportedKeyword(value: Record<string, unknown>): boolean {
  return (
    '$ref' in value || 'allOf' in value || 'oneOf' in value || 'anyOf' in value || 'not' in value
  );
}

function propertyFormat(
  value: unknown,
): { kind: 'string'; format: string | null } | { kind: 'other' } | null {
  if (!record(value) || hasUnsupportedKeyword(value)) return null;
  if (typeof value.type !== 'string') return null;
  if (value.type === 'string') {
    if (!Object.hasOwn(value, 'format') || value.format === undefined) {
      return { kind: 'string', format: null };
    }
    if (typeof value.format !== 'string' || value.format.length === 0) return null;
    return { kind: 'string', format: value.format };
  }
  if (value.type === 'integer' || value.type === 'number' || value.type === 'boolean') {
    return { kind: 'other' };
  }
  return null;
}

function objectStringFormats(value: unknown): FormatMap | null {
  if (
    !record(value) ||
    hasUnsupportedKeyword(value) ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return null;
  const properties: FormatMap = new Map();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const parsed = propertyFormat(value.properties[name]);
    if (!parsed) return null;
    if (parsed.kind === 'string') {
      properties.set(name, parsed.format);
    }
  }
  return properties;
}

function responseFormats(
  value: unknown,
): Map<string, { mediaType: string; properties: FormatMap }> | null {
  if (!record(value)) return null;
  const responses = new Map<string, { mediaType: string; properties: FormatMap }>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
      return null;
    if (!status.startsWith('2')) continue;
    if (response.content === undefined) continue;
    if (!record(response.content)) return null;
    const jsonKeys = Object.keys(response.content).filter(
      (key) => key.toLowerCase() === 'application/json',
    );
    if (jsonKeys.length > 1) return null;
    if (jsonKeys.length === 0) continue;
    const media = response.content[jsonKeys[0]!];
    if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
    const properties = objectStringFormats(media.schema);
    if (!properties) return null;
    responses.set(status, { mediaType: 'application/json', properties });
  }
  return responses;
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
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined && typeof op.operationId !== 'string') ||
        (op.requestBody !== undefined && !record(op.requestBody))
      )
        return null;
      const responses = responseFormats(op.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_FORMAT_WIDENING_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_FORMAT_WIDENING_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Reports removed or replaced format declarations on retained JSON response string properties. */
export function compareOpenApiResponseFormatWidening(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_FORMAT_WIDENING_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of [...oldOperations].sort(([a], [b]) => compareStrings(a, b))) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [status, oldResponse] of [...oldOperation.responses].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const currentResponse = current.responses.get(status);
      if (!currentResponse || currentResponse.mediaType !== oldResponse.mediaType) continue;
      for (const [property, beforeFormat] of [...oldResponse.properties].sort(([a], [b]) =>
        compareStrings(a, b),
      )) {
        if (beforeFormat === null || !currentResponse.properties.has(property)) continue;
        const afterFormat = currentResponse.properties.get(property) ?? null;
        if (afterFormat === beforeFormat) continue;
        if (diagnostics.length >= MAX_DIAGNOSTICS) return inconclusive();
        if (afterFormat === null) {
          diagnostics.push({
            code: 'removed-response-property-format',
            path: current.path,
            method: current.method,
            status,
            mediaType: currentResponse.mediaType,
            property,
            beforeFormat,
            afterFormat: null,
            note: REMOVED_FORMAT_NOTE,
            evidenceLevel: 'static_tool',
          });
        } else {
          diagnostics.push({
            code: 'replaced-response-property-format',
            path: current.path,
            method: current.method,
            status,
            mediaType: currentResponse.mediaType,
            property,
            beforeFormat,
            afterFormat,
            note: REPLACED_FORMAT_NOTE,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_FORMAT_WIDENING_VERSION,
    status: 'complete',
    diagnostics,
  };
}
