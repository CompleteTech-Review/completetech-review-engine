/** Offline comparison of nested i18next interpolation property paths against input shapes. */

export const I18NEXT_NESTED_VARIABLE_PATHS_VERSION = '1.0.0';

export const I18NEXT_NESTED_VARIABLE_PATHS_LIMITS = {
  maxTreeNodes: 20_000,
  maxTreeDepth: 32,
  maxValueLength: 100_000,
  maxKeyLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxRequiredKeys: 5_000,
  maxPathDepth: 32,
  maxPathSegmentLength: 1_024,
  maxTotalPathCharacters: 1_000_000,
  maxFileLength: 1_024,
  maxVariableLength: 1_024,
  maxFormatterLength: 128,
  maxOccurrencesPerMessage: 5_000,
  maxDiagnostics: 20_000,
} as const;

export type I18nextInputShape = {
  readonly [key: string]: 'value' | I18nextInputShape;
};

export interface I18nextNestedVariablePathsInput {
  readonly file: string;
  readonly source: unknown;
  readonly target: unknown;
  readonly requiredKeys: readonly (readonly string[])[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
  readonly interpolation: { readonly prefix: string; readonly suffix: string };
  readonly availableInputs?: unknown;
  readonly availableInputsComplete?: boolean;
  readonly nestingSeparator?: string;
}

export type I18nextNestedVariablePathsDiagnosticCode =
  | 'missing-key'
  | 'unknown-key'
  | 'missing-source-key'
  | 'unsupported-syntax'
  | 'ambiguous-separator'
  | 'unresolved-input'
  | 'missing-variable-path'
  | 'added-variable-path'
  | 'unsupplied-variable-path';

export type I18nextMissingInputReason =
  'missing-root' | 'missing-intermediate' | 'missing-property';

export interface I18nextNestedVariablePathsDiagnostic {
  readonly code: I18nextNestedVariablePathsDiagnosticCode;
  readonly path: readonly string[];
  readonly variablePath?: readonly string[];
  readonly root?: string;
  readonly escaping?: 'escaped' | 'unescaped';
  readonly formatter?: string;
  readonly missingReason?: I18nextMissingInputReason;
}

export interface I18nextNestedVariablePathsResult {
  readonly file: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextNestedVariablePathsDiagnostic[];
}

type Tree = { readonly [key: string]: string | Tree };
type Occurrence = {
  readonly rawVariable: string;
  readonly variablePath: readonly string[];
  readonly root: string;
  readonly escaping: 'escaped' | 'unescaped';
  readonly formatter?: string;
};

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateTree(root: unknown): asserts root is Tree {
  let nodes = 0;
  let characters = 0;
  const seen = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (
      ++nodes > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxTreeNodes ||
      depth > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxTreeDepth
    )
      throw new Error('resource limit');
    if (typeof value === 'string') {
      characters += value.length;
      if (
        value.length > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxValueLength ||
        characters > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxTotalCharacters
      )
        throw new Error('resource limit');
      return;
    }
    if (!isPlainObject(value) || seen.has(value)) throw new Error('invalid resource tree');
    seen.add(value);
    if (Object.getOwnPropertySymbols(value).length) throw new Error('invalid resource tree');
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (
        !key ||
        key.length > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxKeyLength ||
        !descriptor.enumerable ||
        !('value' in descriptor)
      )
        throw new Error('invalid resource tree');
      characters += key.length;
      if (characters > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxTotalCharacters)
        throw new Error('resource limit');
      visit(descriptor.value, depth + 1);
    }
  }
  if (!isPlainObject(root)) throw new Error('invalid resource tree');
  visit(root, 0);
}

function validateInputShape(root: unknown): asserts root is I18nextInputShape {
  let nodes = 0;
  let characters = 0;
  const seen = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (
      ++nodes > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxTreeNodes ||
      depth > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxTreeDepth
    )
      throw new Error('resource limit');
    if (value === 'value') return;
    if (!isPlainObject(value) || seen.has(value)) throw new Error('invalid input shape');
    seen.add(value);
    if (Object.getOwnPropertySymbols(value).length) throw new Error('invalid input shape');
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (
        !key ||
        key.length > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxKeyLength ||
        !descriptor.enumerable ||
        !('value' in descriptor)
      )
        throw new Error('invalid input shape');
      characters += key.length;
      if (characters > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxTotalCharacters)
        throw new Error('resource limit');
      visit(descriptor.value, depth + 1);
    }
  }
  if (!isPlainObject(root)) throw new Error('invalid input shape');
  visit(root, 0);
}

function lookup(tree: Tree, path: readonly string[]): string | Tree | undefined {
  let current: string | Tree = tree;
  for (const segment of path) {
    if (typeof current === 'string' || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment]!;
  }
  return current;
}

// Default {{...}} delimiters and '.' nesting separator; one static property path plus at most one named formatter.
function parseMessage(text: string): Occurrence[] | undefined {
  if (text.includes('$t(')) return undefined;
  const result: Occurrence[] = [];
  let position = 0;
  while (position < text.length) {
    const start = text.indexOf('{{', position);
    const stray = text.indexOf('}}', position);
    if (stray !== -1 && (start === -1 || stray < start)) return undefined;
    if (/[{}]/.test(text.slice(position, start === -1 ? text.length : start))) return undefined;
    if (start === -1) break;
    const end = text.indexOf('}}', start + 2);
    if (end === -1) return undefined;
    const body = text.slice(start + 2, end);
    if (/[\n\r\u2028\u2029{}]/.test(body)) return undefined;
    const unescaped = body.startsWith('-');
    const contents = (unescaped ? body.slice(1) : body).trim();
    const match = /^([\p{L}\p{M}\p{N}_.$]+)(?:\s*,\s*([\p{L}\p{M}\p{N}_-]+))?$/u.exec(contents);
    if (
      !match ||
      match[1]!.length > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxVariableLength ||
      (match[2]?.length ?? 0) > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxFormatterLength
    )
      return undefined;
    const rawVariable = match[1]!;
    if (rawVariable.startsWith('.') || rawVariable.endsWith('.') || rawVariable.includes('..'))
      return undefined;
    const variablePath = rawVariable.split('.');
    if (variablePath.length > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxPathDepth) return undefined;
    result.push({
      rawVariable,
      variablePath,
      root: variablePath[0]!,
      escaping: unescaped ? 'unescaped' : 'escaped',
      ...(match[2] ? { formatter: match[2] } : {}),
    });
    if (result.length > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxOccurrencesPerMessage)
      return undefined;
    position = end + 2;
  }
  return result;
}

function hasLiteralDotMatch(shape: I18nextInputShape, rawVariable: string): boolean {
  const visited = new Set<string>();
  const nodeIds = new Map<object, number>();
  let nextId = 0;

  const getId = (node: object): number => {
    let id = nodeIds.get(node);
    if (id === undefined) {
      id = nextId++;
      nodeIds.set(node, id);
    }
    return id;
  };

  function visit(node: I18nextInputShape, offset: number, usedLiteralDot: boolean): boolean {
    const state = `${getId(node)}:${offset}:${usedLiteralDot ? 1 : 0}`;
    if (visited.has(state)) return false;
    visited.add(state);

    const remaining = rawVariable.slice(offset);
    for (const key of Object.keys(node)) {
      const literalDot = usedLiteralDot || key.includes('.');
      if (key === remaining) {
        if (literalDot) return true;
        continue;
      }
      if (
        remaining.startsWith(`${key}.`) &&
        node[key] !== 'value' &&
        visit(node[key]!, offset + key.length + 1, literalDot)
      ) {
        return true;
      }
    }
    return false;
  }

  return visit(shape, 0, false);
}

function checkInputPath(
  shape: I18nextInputShape,
  variablePath: readonly string[],
):
  | { readonly present: true }
  | { readonly present: false; readonly reason: I18nextMissingInputReason } {
  let current: 'value' | I18nextInputShape = shape;
  for (let i = 0; i < variablePath.length; i++) {
    const segment = variablePath[i]!;
    if (current === 'value') {
      return { present: false, reason: 'missing-intermediate' };
    }
    if (!Object.hasOwn(current, segment)) {
      if (i === 0) return { present: false, reason: 'missing-root' };
      if (i < variablePath.length - 1) return { present: false, reason: 'missing-intermediate' };
      return { present: false, reason: 'missing-property' };
    }
    current = current[segment]!;
  }
  return { present: true };
}

function occurrenceKey(item: Occurrence): string {
  return JSON.stringify([item.escaping, item.variablePath, item.formatter ?? '']);
}

export function compareI18nextNestedVariablePaths(
  input: I18nextNestedVariablePathsInput,
): I18nextNestedVariablePathsResult {
  if (
    !input ||
    typeof input.file !== 'string' ||
    !input.file.trim() ||
    input.file.length > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxFileLength ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean' ||
    !input.interpolation ||
    typeof input.interpolation.prefix !== 'string' ||
    typeof input.interpolation.suffix !== 'string' ||
    (input.availableInputsComplete !== undefined &&
      typeof input.availableInputsComplete !== 'boolean') ||
    (input.nestingSeparator !== undefined && typeof input.nestingSeparator !== 'string') ||
    !Array.isArray(input.requiredKeys) ||
    input.requiredKeys.length > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxRequiredKeys
  )
    throw new Error('invalid input');

  validateTree(input.source);
  validateTree(input.target);
  const inputShape = input.availableInputs;
  if (inputShape !== undefined) validateInputShape(inputShape);

  const unique = new Map<string, readonly string[]>();
  let pathCharacters = 0;
  for (const path of input.requiredKeys) {
    if (
      !Array.isArray(path) ||
      path.length === 0 ||
      path.length > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxPathDepth
    )
      throw new Error('invalid path');
    for (let i = 0; i < path.length; i++) {
      const segment = path[i];
      if (
        !Object.hasOwn(path, i) ||
        typeof segment !== 'string' ||
        !segment ||
        segment.length > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxPathSegmentLength
      )
        throw new Error('invalid path');
      pathCharacters += segment.length;
    }
    if (pathCharacters > I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxTotalPathCharacters)
      throw new Error('resource limit');
    unique.set(JSON.stringify(path), [...path]);
  }

  const diagnostics: I18nextNestedVariablePathsDiagnostic[] = [];
  let status: I18nextNestedVariablePathsResult['status'] = 'checked';
  const append = (diagnostic: I18nextNestedVariablePathsDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_NESTED_VARIABLE_PATHS_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };

  const supportedDelimiters =
    input.interpolation.prefix === '{{' && input.interpolation.suffix === '}}';
  const supportedSeparator = input.nestingSeparator === undefined || input.nestingSeparator === '.';

  for (const [, path] of [...unique].sort(([a], [b]) => compareStrings(a, b))) {
    const source = lookup(input.source, path);
    const target = lookup(input.target, path);
    if (typeof source === 'object' || typeof target === 'object') {
      append({ code: 'unsupported-syntax', path });
      status = 'inconclusive';
      continue;
    }
    if (source === undefined) {
      append({ code: input.sourceComplete ? 'missing-source-key' : 'unknown-key', path });
      continue;
    }
    if (target === undefined) {
      append({ code: input.targetComplete ? 'missing-key' : 'unknown-key', path });
      continue;
    }

    const left = supportedDelimiters && supportedSeparator ? parseMessage(source) : undefined;
    const right = supportedDelimiters && supportedSeparator ? parseMessage(target) : undefined;
    if (!left || !right) {
      append({ code: 'unsupported-syntax', path });
      status = 'inconclusive';
      continue;
    }

    const from = new Map<string, Occurrence>();
    const to = new Map<string, Occurrence>();
    for (const item of left) from.set(occurrenceKey(item), item);
    for (const item of right) to.set(occurrenceKey(item), item);

    const allKeys = [...new Set([...from.keys(), ...to.keys()])].sort(compareStrings);
    const checkedAmbiguous = new Set<string>();
    const checkedInputs = new Set<string>();

    for (const key of allKeys) {
      const fromItem = from.get(key);
      const toItem = to.get(key);
      const item = (fromItem ?? toItem)!;
      const baseDiagnostic = {
        path,
        variablePath: item.variablePath,
        root: item.root,
        escaping: item.escaping,
        ...(item.formatter ? { formatter: item.formatter } : {}),
      };

      if (fromItem && !toItem) {
        append({ code: 'missing-variable-path', ...baseDiagnostic });
      }
      if (toItem && !fromItem) {
        append({ code: 'added-variable-path', ...baseDiagnostic });
      }

      if (inputShape !== undefined) {
        if (hasLiteralDotMatch(inputShape, item.rawVariable)) {
          if (!checkedAmbiguous.has(key)) {
            checkedAmbiguous.add(key);
            append({ code: 'ambiguous-separator', ...baseDiagnostic });
            status = 'inconclusive';
          }
          continue;
        }
        if (!checkedInputs.has(key)) {
          checkedInputs.add(key);
          const lookupResult = checkInputPath(inputShape, item.variablePath);
          if (!lookupResult.present) {
            if (input.availableInputsComplete === true) {
              append({
                code: 'unsupplied-variable-path',
                ...baseDiagnostic,
                missingReason: lookupResult.reason,
              });
            } else {
              append({ code: 'unresolved-input', ...baseDiagnostic });
              status = 'inconclusive';
            }
          }
        }
      }
    }
  }

  return {
    file: input.file,
    validatorVersion: I18NEXT_NESTED_VARIABLE_PATHS_VERSION,
    evidenceLevel: 'static_tool',
    status,
    diagnostics,
  };
}
