/** A narrow offline comparison of writable OpenAPI request properties becoming readOnly. */
export const OPENAPI_REQUEST_READONLY_FLIP_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const localComponentRefPattern = /^#\/components\/schemas\/([A-Za-z0-9._-]+)$/;
const compositionKeywords = ['allOf', 'oneOf', 'anyOf', 'not'] as const;

type Method = (typeof methods)[number];

type FieldNode = {
  location: string;
  required: boolean;
  hasOptionalParent: boolean;
  readOnly: boolean;
  writeOnly: boolean;
};

type UnresolvedIssue = {
  code: 'conflicting-access-flags' | 'unresolved-composition' | 'unsupported-reference';
  propertyPath: readonly string[];
  location: string;
};

type MediaExtraction = {
  fields: Map<string, FieldNode>;
  unresolved: UnresolvedIssue[];
};

type OperationEntry = {
  path: string;
  method: Method;
  media: Map<string, MediaExtraction>;
};

export type RequestReadOnlyFlipDiagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'request-property-readonly-flip';
      path: string;
      method: Method;
      mediaType: string;
      propertyPath: readonly string[];
      beforeLocation: string;
      afterLocation: string;
      beforeRequired: boolean;
      afterRequired: boolean;
      hasOptionalParentBefore: boolean;
      hasOptionalParentAfter: boolean;
      optionalParent: boolean;
      evidenceLevel: 'static_tool';
    };

export type RequestReadOnlyFlipUnresolvedDiagnostic = {
  code: 'conflicting-access-flags' | 'unresolved-composition' | 'unsupported-reference';
  path: string;
  method: Method;
  mediaType: string;
  propertyPath: readonly string[];
  beforeLocation: string | null;
  afterLocation: string | null;
  evidenceLevel: 'static_tool';
};

export type RequestReadOnlyFlipResult = {
  validatorVersion: typeof OPENAPI_REQUEST_READONLY_FLIP_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly RequestReadOnlyFlipDiagnostic[];
  unresolved: readonly RequestReadOnlyFlipUnresolvedDiagnostic[];
};

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function escapePointer(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function joinPointer(base: string, segment: string): string {
  return `${base}/${escapePointer(segment)}`;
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

function isJsonMediaType(canonical: string): boolean {
  return canonical === 'application/json' || canonical.endsWith('+json');
}

function hasCompositionKeyword(value: Record<string, unknown>): boolean {
  return compositionKeywords.some((key) => Object.hasOwn(value, key));
}

function walkSchema(
  schema: unknown,
  location: string,
  components: Record<string, unknown> | null,
  propertyPath: readonly string[],
  required: boolean,
  hasOptionalParent: boolean,
  isRoot: boolean,
  activeRefs: Set<string>,
  fields: Map<string, FieldNode>,
  unresolved: UnresolvedIssue[],
): boolean {
  if (!record(schema)) return false;

  if (Object.hasOwn(schema, '$dynamicRef')) {
    unresolved.push({ code: 'unsupported-reference', propertyPath, location });
    return true;
  }

  if (Object.hasOwn(schema, '$ref')) {
    const ref = schema.$ref;
    if (typeof ref !== 'string') {
      unresolved.push({ code: 'unsupported-reference', propertyPath, location });
      return true;
    }
    const match = localComponentRefPattern.exec(ref);
    if (!match || !components || !Object.hasOwn(components, match[1]!)) {
      unresolved.push({ code: 'unsupported-reference', propertyPath, location });
      return true;
    }
    const targetName = match[1]!;
    if (activeRefs.has(targetName)) {
      unresolved.push({ code: 'unsupported-reference', propertyPath, location });
      return true;
    }
    // Check sibling readOnly/writeOnly flags alongside $ref (OpenAPI 3.1).
    const siblingReadOnly = Object.hasOwn(schema, 'readOnly') ? schema.readOnly : undefined;
    const siblingWriteOnly = Object.hasOwn(schema, 'writeOnly') ? schema.writeOnly : undefined;
    if (siblingReadOnly !== undefined && typeof siblingReadOnly !== 'boolean') return false;
    if (siblingWriteOnly !== undefined && typeof siblingWriteOnly !== 'boolean') return false;
    if (hasCompositionKeyword(schema)) {
      unresolved.push({ code: 'unresolved-composition', propertyPath, location });
      return true;
    }
    const targetLocation = `#/components/schemas/${escapePointer(targetName)}`;
    const target = components[targetName];
    if (!record(target)) return false;

    activeRefs.add(targetName);
    const ok = walkSchema(
      target,
      targetLocation,
      components,
      propertyPath,
      required,
      hasOptionalParent,
      isRoot,
      activeRefs,
      fields,
      unresolved,
    );
    activeRefs.delete(targetName);
    if (!ok) return false;

    if (!isRoot && (siblingReadOnly !== undefined || siblingWriteOnly !== undefined)) {
      const key = JSON.stringify(propertyPath);
      const existing = fields.get(key);
      if (existing) {
        const readOnly = siblingReadOnly ?? existing.readOnly;
        const writeOnly = siblingWriteOnly ?? existing.writeOnly;
        if (readOnly && writeOnly) {
          fields.delete(key);
          unresolved.push({ code: 'conflicting-access-flags', propertyPath, location });
        } else {
          fields.set(key, { ...existing, readOnly, writeOnly });
        }
      }
    }
    return true;
  }

  if (Object.hasOwn(schema, 'readOnly') && typeof schema.readOnly !== 'boolean') return false;
  if (Object.hasOwn(schema, 'writeOnly') && typeof schema.writeOnly !== 'boolean') return false;

  const readOnly = schema.readOnly === true;
  const writeOnly = schema.writeOnly === true;

  if (hasCompositionKeyword(schema)) {
    unresolved.push({ code: 'unresolved-composition', propertyPath, location });
    return true;
  }

  if (!isRoot) {
    if (readOnly && writeOnly) {
      unresolved.push({ code: 'conflicting-access-flags', propertyPath, location });
      return true;
    }
    fields.set(JSON.stringify(propertyPath), {
      location,
      required,
      hasOptionalParent,
      readOnly,
      writeOnly,
    });
  }

  if (Object.hasOwn(schema, 'properties')) {
    if (!record(schema.properties)) return false;
    const requiredSet = new Set<string>();
    if (Object.hasOwn(schema, 'required')) {
      if (!Array.isArray(schema.required)) return false;
      for (const name of schema.required) {
        if (typeof name !== 'string' || requiredSet.has(name)) return false;
        requiredSet.add(name);
      }
    }
    const nextOptionalParent = isRoot ? false : hasOptionalParent || !required;
    for (const propName of Object.keys(schema.properties).sort(compareStrings)) {
      const propSchema = schema.properties[propName];
      const propLocation = joinPointer(joinPointer(location, 'properties'), propName);
      const ok = walkSchema(
        propSchema,
        propLocation,
        components,
        [...propertyPath, propName],
        requiredSet.has(propName),
        nextOptionalParent,
        false,
        activeRefs,
        fields,
        unresolved,
      );
      if (!ok) return false;
    }
  }

  if (Object.hasOwn(schema, 'items')) {
    if (Array.isArray(schema.items)) {
      unresolved.push({
        code: 'unresolved-composition',
        propertyPath: [...propertyPath, '[]'],
        location: joinPointer(location, 'items'),
      });
      return true;
    }
    const nextOptionalParent = isRoot ? false : hasOptionalParent || !required;
    const ok = walkSchema(
      schema.items,
      joinPointer(location, 'items'),
      components,
      [...propertyPath, '[]'],
      true,
      nextOptionalParent,
      false,
      activeRefs,
      fields,
      unresolved,
    );
    if (!ok) return false;
  }

  return true;
}

function extractRequestMedia(
  requestBody: unknown,
  baseLocation: string,
  components: Record<string, unknown> | null,
): Map<string, MediaExtraction> | null {
  if (requestBody === undefined) return new Map();
  if (!record(requestBody)) return null;
  if (Object.hasOwn(requestBody, '$ref') || Object.hasOwn(requestBody, '$dynamicRef')) return null;
  if (!only(requestBody, ['description', 'required', 'content'])) return null;
  if (
    (requestBody.description !== undefined && typeof requestBody.description !== 'string') ||
    (requestBody.required !== undefined && typeof requestBody.required !== 'boolean') ||
    !record(requestBody.content)
  )
    return null;

  const mediaMap = new Map<string, MediaExtraction>();
  const contentLocation = joinPointer(baseLocation, 'content');
  for (const rawMediaType of Object.keys(requestBody.content).sort(compareStrings)) {
    const canonical = rawMediaType.toLowerCase();
    const media = requestBody.content[rawMediaType];
    if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
    if (!isJsonMediaType(canonical)) continue;
    if (mediaMap.has(canonical)) return null;
    if (media.schema === undefined) continue;
    const schemaLocation = joinPointer(joinPointer(contentLocation, rawMediaType), 'schema');
    const fields = new Map<string, FieldNode>();
    const unresolved: UnresolvedIssue[] = [];
    const ok = walkSchema(
      media.schema,
      schemaLocation,
      components,
      [],
      true,
      false,
      true,
      new Set(),
      fields,
      unresolved,
    );
    if (!ok) return null;
    mediaMap.set(canonical, { fields, unresolved });
  }
  return mediaMap;
}

function extract(value: unknown): Map<string, OperationEntry> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths', 'components']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;

  let components: Record<string, unknown> | null = null;
  if (value.components !== undefined) {
    if (!record(value.components) || !only(value.components, ['schemas'])) return null;
    if (value.components.schemas !== undefined) {
      if (!record(value.components.schemas)) return null;
      components = value.components.schemas;
    }
  }

  const result = new Map<string, OperationEntry>();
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
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const opLocation = joinPointer(joinPointer('#/paths', path), method);
      const media = extractRequestMedia(
        op.requestBody,
        joinPointer(opLocation, 'requestBody'),
        components,
      );
      if (!media) return null;
      result.set(JSON.stringify([path, method]), { path, method, media });
    }
  }
  return result;
}

function comparePropertyPaths(a: readonly string[], b: readonly string[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const cmp = compareStrings(a[i]!, b[i]!);
    if (cmp !== 0) return cmp;
  }
  return a.length - b.length;
}

/**
 * Compares normalized OpenAPI request body properties for writable-to-readOnly flips.
 * Conflicting flags, unresolved composition, and unsupported references are separated
 * into `unresolved` and never emitted as confirmed flip diagnostics.
 */
export function compareOpenApiRequestReadOnlyFlips(
  before: unknown,
  after: unknown,
): RequestReadOnlyFlipResult {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_READONLY_FLIP_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
      unresolved: [],
    };

  const diagnostics: Exclude<RequestReadOnlyFlipDiagnostic, { code: 'inconclusive' }>[] = [];
  const unresolved: RequestReadOnlyFlipUnresolvedDiagnostic[] = [];

  for (const [opKey, oldOp] of oldOperations) {
    const newOp = newOperations.get(opKey);
    if (!newOp) continue;
    for (const mediaType of [...oldOp.media.keys()].sort(compareStrings)) {
      const oldMedia = oldOp.media.get(mediaType)!;
      const newMedia = newOp.media.get(mediaType);
      if (!newMedia) continue;

      const unresolvedByKey = new Map<string, RequestReadOnlyFlipUnresolvedDiagnostic>();
      for (const issue of oldMedia.unresolved) {
        const key = `${issue.code}:${JSON.stringify(issue.propertyPath)}`;
        unresolvedByKey.set(key, {
          code: issue.code,
          path: oldOp.path,
          method: oldOp.method,
          mediaType,
          propertyPath: issue.propertyPath,
          beforeLocation: issue.location,
          afterLocation: null,
          evidenceLevel: 'static_tool',
        });
      }
      for (const issue of newMedia.unresolved) {
        const key = `${issue.code}:${JSON.stringify(issue.propertyPath)}`;
        const existing = unresolvedByKey.get(key);
        if (existing) {
          existing.afterLocation = issue.location;
        } else {
          unresolvedByKey.set(key, {
            code: issue.code,
            path: oldOp.path,
            method: oldOp.method,
            mediaType,
            propertyPath: issue.propertyPath,
            beforeLocation: null,
            afterLocation: issue.location,
            evidenceLevel: 'static_tool',
          });
        }
      }
      for (const entry of unresolvedByKey.values()) {
        unresolved.push(entry);
      }

      const sortedFieldKeys = [...oldMedia.fields.keys()].sort((a, b) =>
        comparePropertyPaths(JSON.parse(a) as string[], JSON.parse(b) as string[]),
      );
      for (const fieldKey of sortedFieldKeys) {
        const oldField = oldMedia.fields.get(fieldKey)!;
        const newField = newMedia.fields.get(fieldKey);
        if (!newField) continue;
        if (!oldField.readOnly && newField.readOnly) {
          diagnostics.push({
            code: 'request-property-readonly-flip',
            path: oldOp.path,
            method: oldOp.method,
            mediaType,
            propertyPath: JSON.parse(fieldKey) as string[],
            beforeLocation: oldField.location,
            afterLocation: newField.location,
            beforeRequired: oldField.required,
            afterRequired: newField.required,
            hasOptionalParentBefore: oldField.hasOptionalParent,
            hasOptionalParentAfter: newField.hasOptionalParent,
            optionalParent: oldField.hasOptionalParent || newField.hasOptionalParent,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      compareStrings(a.method, b.method) ||
      compareStrings(a.mediaType, b.mediaType) ||
      comparePropertyPaths(a.propertyPath, b.propertyPath),
  );
  unresolved.sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      compareStrings(a.method, b.method) ||
      compareStrings(a.mediaType, b.mediaType) ||
      compareStrings(a.code, b.code) ||
      comparePropertyPaths(a.propertyPath, b.propertyPath),
  );

  return {
    validatorVersion: OPENAPI_REQUEST_READONLY_FLIP_VERSION,
    status: unresolved.length > 0 ? 'inconclusive' : 'complete',
    diagnostics,
    unresolved,
  };
}
