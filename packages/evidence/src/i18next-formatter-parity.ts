/** Offline parity check for the documented i18next interpolation formatter subset. */

export const I18NEXT_FORMATTER_PARITY_VERSION = '1.0.0';

export const I18NEXT_FORMATTER_PARITY_LIMITS = {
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

export interface I18nextFormatterParityInput {
  readonly file: string;
  readonly source: unknown;
  readonly target: unknown;
  readonly requiredKeys: readonly (readonly string[])[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
  readonly interpolation: { readonly prefix: string; readonly suffix: string };
}

export type I18nextFormatterParityDiagnosticCode =
  | 'missing-key'
  | 'unknown-key'
  | 'missing-source-key'
  | 'unsupported-syntax'
  | 'missing-formatter'
  | 'added-formatter';

export interface I18nextFormatterParityDiagnostic {
  readonly code: I18nextFormatterParityDiagnosticCode;
  readonly path: readonly string[];
  readonly variable?: string;
  readonly escaping?: 'escaped' | 'unescaped';
  readonly formatter?: string;
}

export interface I18nextFormatterParityResult {
  readonly file: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextFormatterParityDiagnostic[];
}

type Tree = { readonly [key: string]: string | Tree };
type Occurrence = {
  readonly variable: string;
  readonly escaping: 'escaped' | 'unescaped';
  readonly formatter?: string;
};

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateTree(root: unknown): asserts root is Tree {
  let nodes = 0;
  let characters = 0;
  const seen = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (
      ++nodes > I18NEXT_FORMATTER_PARITY_LIMITS.maxTreeNodes ||
      depth > I18NEXT_FORMATTER_PARITY_LIMITS.maxTreeDepth
    )
      throw new Error('resource limit');
    if (typeof value === 'string') {
      characters += value.length;
      if (
        value.length > I18NEXT_FORMATTER_PARITY_LIMITS.maxValueLength ||
        characters > I18NEXT_FORMATTER_PARITY_LIMITS.maxTotalCharacters
      )
        throw new Error('resource limit');
      return;
    }
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype &&
        Object.getPrototypeOf(value) !== null) ||
      seen.has(value)
    )
      throw new Error('invalid resource tree');
    seen.add(value);
    if (Object.getOwnPropertySymbols(value).length) throw new Error('invalid resource tree');
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (
        !key ||
        key.length > I18NEXT_FORMATTER_PARITY_LIMITS.maxKeyLength ||
        !descriptor.enumerable ||
        !('value' in descriptor)
      )
        throw new Error('invalid resource tree');
      characters += key.length;
      if (characters > I18NEXT_FORMATTER_PARITY_LIMITS.maxTotalCharacters)
        throw new Error('resource limit');
      visit(descriptor.value, depth + 1);
    }
  }
  if (!root || typeof root !== 'object' || Array.isArray(root))
    throw new Error('invalid resource tree');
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

// Default {{...}} delimiters; one bare variable plus at most one named formatter.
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
      match[1]!.length > I18NEXT_FORMATTER_PARITY_LIMITS.maxVariableLength ||
      (match[2]?.length ?? 0) > I18NEXT_FORMATTER_PARITY_LIMITS.maxFormatterLength
    )
      return undefined;
    result.push({
      variable: match[1]!,
      escaping: unescaped ? 'unescaped' : 'escaped',
      ...(match[2] ? { formatter: match[2] } : {}),
    });
    if (result.length > I18NEXT_FORMATTER_PARITY_LIMITS.maxOccurrencesPerMessage) return undefined;
    position = end + 2;
  }
  return result;
}

export function compareI18nextFormatterParity(
  input: I18nextFormatterParityInput,
): I18nextFormatterParityResult {
  if (
    !input ||
    typeof input.file !== 'string' ||
    !input.file.trim() ||
    input.file.length > I18NEXT_FORMATTER_PARITY_LIMITS.maxFileLength ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean' ||
    !input.interpolation ||
    typeof input.interpolation.prefix !== 'string' ||
    typeof input.interpolation.suffix !== 'string' ||
    !Array.isArray(input.requiredKeys) ||
    input.requiredKeys.length > I18NEXT_FORMATTER_PARITY_LIMITS.maxRequiredKeys
  )
    throw new Error('invalid input');
  validateTree(input.source);
  validateTree(input.target);
  const unique = new Map<string, readonly string[]>();
  let pathCharacters = 0;
  for (const path of input.requiredKeys) {
    if (
      !Array.isArray(path) ||
      path.length === 0 ||
      path.length > I18NEXT_FORMATTER_PARITY_LIMITS.maxPathDepth
    )
      throw new Error('invalid path');
    for (let i = 0; i < path.length; i++) {
      const segment = path[i];
      if (
        !Object.hasOwn(path, i) ||
        typeof segment !== 'string' ||
        !segment ||
        segment.length > I18NEXT_FORMATTER_PARITY_LIMITS.maxPathSegmentLength
      )
        throw new Error('invalid path');
      pathCharacters += segment.length;
    }
    if (pathCharacters > I18NEXT_FORMATTER_PARITY_LIMITS.maxTotalPathCharacters)
      throw new Error('resource limit');
    unique.set(JSON.stringify(path), [...path]);
  }
  const diagnostics: I18nextFormatterParityDiagnostic[] = [];
  let status: I18nextFormatterParityResult['status'] = 'checked';
  const append = (diagnostic: I18nextFormatterParityDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_FORMATTER_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  const supportedDelimiters =
    input.interpolation.prefix === '{{' && input.interpolation.suffix === '}}';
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
    const left = supportedDelimiters ? parseMessage(source) : undefined;
    const right = supportedDelimiters ? parseMessage(target) : undefined;
    if (!left || !right) {
      append({ code: 'unsupported-syntax', path });
      status = 'inconclusive';
      continue;
    }
    const key = (item: Occurrence): string => `${item.escaping}\0${item.variable}`;
    const formats = (items: readonly Occurrence[]): Map<string, Set<string>> => {
      const result = new Map<string, Set<string>>();
      for (const item of items) {
        const identity = key(item);
        const set = result.get(identity) ?? new Set<string>();
        set.add(item.formatter ?? '');
        result.set(identity, set);
      }
      return result;
    };
    const from = formats(left);
    const to = formats(right);
    const identities = [...new Set([...from.keys(), ...to.keys()])].sort(compareStrings);
    for (const identity of identities) {
      const [escaping, variable] = identity.split('\0') as ['escaped' | 'unescaped', string];
      const fromSet = from.get(identity) ?? new Set<string>();
      const toSet = to.get(identity) ?? new Set<string>();
      for (const formatter of [...fromSet].filter((item) => !toSet.has(item)).sort(compareStrings))
        append({
          code: 'missing-formatter',
          path,
          variable,
          escaping,
          ...(formatter ? { formatter } : {}),
        });
      for (const formatter of [...toSet].filter((item) => !fromSet.has(item)).sort(compareStrings))
        append({
          code: 'added-formatter',
          path,
          variable,
          escaping,
          ...(formatter ? { formatter } : {}),
        });
    }
  }
  return {
    file: input.file,
    validatorVersion: I18NEXT_FORMATTER_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    status,
    diagnostics,
  };
}
