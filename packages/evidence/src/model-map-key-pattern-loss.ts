/** Offline model-inferred comparison for removed draft 2020-12 dictionary key patterns. */
export const MODEL_MAP_KEY_PATTERN_LOSS_VERSION = '1.0.0';

type Diagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'removed-property-name-pattern';
      readonly propertyPath: string;
      readonly beforePattern: string;
      readonly newlyAllowedKey: string;
      readonly evidenceLevel: 'model_inferred';
    };

type Schema = Record<string, unknown>;
const MAX_NODES = 20_000;
const MAX_DEPTH = 32;
const MAX_TEXT = 512;
const MAX_DIAGNOSTICS = 1000;
const MAX_PATH_LENGTH = 4096;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function record(value: unknown): value is Schema {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function bounded(value: unknown): boolean {
  let nodes = 0;
  const seen = new Set<object>();
  function visit(item: unknown, depth: number): boolean {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof item === 'string') return item.length <= MAX_TEXT;
    if (item === null || typeof item === 'boolean' || typeof item === 'number') return true;
    if ((!record(item) && !Array.isArray(item)) || seen.has(item)) return false;
    seen.add(item);
    const keys = Object.keys(item);
    if (
      keys.length > 1000 ||
      (Array.isArray(item) && (item.length > 1000 || keys.length !== item.length))
    )
      return false;
    for (const key of keys) {
      if (key.length > MAX_TEXT || !visit((item as Record<string, unknown>)[key], depth + 1))
        return false;
    }
    seen.delete(item);
    return true;
  }
  return visit(value, 0);
}

function schema(value: unknown): value is Schema {
  if (!record(value)) return false;
  const supported = [
    'type',
    'properties',
    'propertyNames',
    'additionalProperties',
    'patternProperties',
    'minProperties',
    'maxProperties',
    'unevaluatedProperties',
    'minLength',
    'maxLength',
  ];
  if (Object.keys(value).some((key) => !supported.includes(key))) return false;
  if (value.type !== undefined && value.type !== 'object') return false;
  if (
    value.propertyNames !== undefined &&
    (!record(value.propertyNames) ||
      Object.keys(value.propertyNames).some(
        (key) => !['pattern', 'minLength', 'maxLength'].includes(key),
      ) ||
      (value.propertyNames.pattern !== undefined &&
        typeof value.propertyNames.pattern !== 'string'))
  )
    return false;
  if (value.patternProperties !== undefined && !record(value.patternProperties)) return false;
  for (const keyword of ['additionalProperties', 'unevaluatedProperties']) {
    if (
      value[keyword] !== undefined &&
      typeof value[keyword] !== 'boolean' &&
      !schema(value[keyword])
    )
      return false;
  }
  for (const keyword of ['minProperties', 'maxProperties']) {
    if (
      value[keyword] !== undefined &&
      (!Number.isSafeInteger(value[keyword]) || (value[keyword] as number) < 0)
    )
      return false;
  }
  if (value.properties !== undefined) {
    if (!record(value.properties)) return false;
    for (const child of Object.values(value.properties)) if (!schema(child)) return false;
  }
  return true;
}

// Accept an anchored prefix made only of literal characters. Regex metacharacters must be escaped.
function literalPrefix(pattern: string): string | null {
  if (!pattern.startsWith('^') || pattern.length < 2) return null;
  let literal = '';
  for (let i = 1; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === '\\') {
      const next = pattern[++i];
      if (next === undefined || !'\\.^$|?*+()[]{}'.includes(next)) return null;
      literal += next;
    } else if ('^$.*+?()[]{}|'.includes(char)) return null;
    else literal += char;
  }
  return literal || null;
}

function candidateKey(before: Schema, after: Schema, prefix: string): string | null {
  const beforeNames = before.propertyNames;
  const afterNames = after.propertyNames;
  if (
    !record(beforeNames) ||
    Object.keys(beforeNames).length !== 1 ||
    literalPrefix(String(beforeNames.pattern)) !== prefix ||
    (afterNames !== undefined && (!record(afterNames) || Object.keys(afterNames).length !== 0)) ||
    before.patternProperties !== undefined ||
    after.patternProperties !== undefined ||
    before.additionalProperties === false ||
    after.additionalProperties === false ||
    before.unevaluatedProperties === false ||
    after.unevaluatedProperties === false ||
    (typeof before.maxProperties === 'number' && before.maxProperties < 1) ||
    (typeof after.maxProperties === 'number' && after.maxProperties < 1)
  )
    return null;

  const declared = new Set([
    ...Object.keys(record(before.properties) ? before.properties : {}),
    ...Object.keys(record(after.properties) ? after.properties : {}),
  ]);
  for (let length = 1; length <= MAX_TEXT; length++) {
    for (const char of ['x', 'y', 'z', 'w']) {
      const key = char.repeat(length);
      if (!declared.has(key) && !key.startsWith(prefix)) return key;
    }
  }
  return null;
}

function pathProperty(path: string, name: string): string {
  return `${path}.properties[${JSON.stringify(name)}]`;
}

export function compareModelMapKeyPatternLoss(input: {
  readonly before: unknown;
  readonly after: unknown;
}): {
  readonly validatorVersion: typeof MODEL_MAP_KEY_PATTERN_LOSS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly Diagnostic[];
} {
  if (
    !record(input) ||
    !bounded(input.before) ||
    !bounded(input.after) ||
    !schema(input.before) ||
    !schema(input.after)
  )
    return {
      validatorVersion: MODEL_MAP_KEY_PATTERN_LOSS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };

  const diagnostics: Extract<Diagnostic, { code: 'removed-property-name-pattern' }>[] = [];
  let oversizedOutput = false;
  function walk(before: Schema, after: Schema, path: string): void {
    if (path.length > MAX_PATH_LENGTH || diagnostics.length > MAX_DIAGNOSTICS) {
      oversizedOutput = true;
      return;
    }
    if (record(before.propertyNames) && typeof before.propertyNames.pattern === 'string') {
      const prefix = literalPrefix(before.propertyNames.pattern);
      if (prefix !== null && after.propertyNames === undefined) {
        const key = candidateKey(before, after, prefix);
        if (key !== null)
          diagnostics.push({
            code: 'removed-property-name-pattern',
            propertyPath: path,
            beforePattern: before.propertyNames.pattern,
            newlyAllowedKey: key,
            evidenceLevel: 'model_inferred',
          });
      }
    }
    if (record(before.properties) && record(after.properties)) {
      for (const name of Object.keys(before.properties)
        .filter((key) => Object.hasOwn(after.properties!, key))
        .sort(compareStrings)) {
        walk(
          before.properties[name] as Schema,
          after.properties[name] as Schema,
          pathProperty(path, name),
        );
      }
    }
  }
  walk(input.before, input.after, '$');
  if (oversizedOutput || diagnostics.length > MAX_DIAGNOSTICS)
    return {
      validatorVersion: MODEL_MAP_KEY_PATTERN_LOSS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };
  return {
    validatorVersion: MODEL_MAP_KEY_PATTERN_LOSS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
