/** Offline parity check for ordered chains of simple i18next formatters. */

export const I18NEXT_FORMATTER_CHAIN_ORDER_VERSION = '1.0.0';

export const I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS = {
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
  maxFormattersPerOccurrence: 32,
  maxOccurrencesPerMessage: 5_000,
  maxDiagnostics: 20_000,
} as const;

export interface I18nextFormatterChainOrderInput {
  readonly file: string;
  readonly source: unknown;
  readonly target: unknown;
  readonly requiredKeys: readonly (readonly string[])[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
  readonly interpolation: { readonly prefix: string; readonly suffix: string };
}

export type I18nextFormatterChainOrderDiagnosticCode =
  | 'missing-key'
  | 'unknown-key'
  | 'missing-source-key'
  | 'unsupported-syntax'
  | 'missing-chain'
  | 'added-chain';

export interface I18nextFormatterChainOrderDiagnostic {
  readonly code: I18nextFormatterChainOrderDiagnosticCode;
  readonly path: readonly string[];
  readonly variable?: string;
  readonly escaping?: 'escaped' | 'unescaped';
  readonly formatters?: readonly string[];
}

export interface I18nextFormatterChainOrderResult {
  readonly file: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextFormatterChainOrderDiagnostic[];
}

type Tree = { readonly [key: string]: string | Tree };
type Occurrence = {
  readonly variable: string;
  readonly escaping: 'escaped' | 'unescaped';
  readonly formatters: readonly string[];
};

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateTree(root: unknown): asserts root is Tree {
  let nodes = 0;
  let characters = 0;
  const seen = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (
      ++nodes > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxTreeNodes ||
      depth > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxTreeDepth
    )
      throw new Error('resource limit');
    if (typeof value === 'string') {
      characters += value.length;
      if (
        value.length > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxValueLength ||
        characters > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxTotalCharacters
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
      seen.has(value) ||
      Object.getOwnPropertySymbols(value).length
    )
      throw new Error('invalid resource tree');
    seen.add(value);
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (
        !key ||
        key.length > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxKeyLength ||
        !descriptor.enumerable ||
        !('value' in descriptor)
      )
        throw new Error('invalid resource tree');
      characters += key.length;
      if (characters > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxTotalCharacters)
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

// Supports default {{...}} delimiters, a variable, and an ordered list of bare formatter names.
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
    const match =
      /^([\p{L}\p{M}\p{N}_.$]+)(?:\s*,\s*([\p{L}\p{M}\p{N}_-]+(?:\s*,\s*[\p{L}\p{M}\p{N}_-]+)*))?$/u.exec(
        contents,
      );
    if (!match || match[1]!.length > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxVariableLength)
      return undefined;
    const formatters = match[2] ? match[2].split(/\s*,\s*/) : [];
    if (
      formatters.some(
        (name) => !name || name.length > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxFormatterLength,
      ) ||
      formatters.length > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxFormattersPerOccurrence
    )
      return undefined;
    result.push({ variable: match[1]!, escaping: unescaped ? 'unescaped' : 'escaped', formatters });
    if (result.length > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxOccurrencesPerMessage)
      return undefined;
    position = end + 2;
  }
  return result;
}

export function compareI18nextFormatterChainOrder(
  input: I18nextFormatterChainOrderInput,
): I18nextFormatterChainOrderResult {
  if (
    !input ||
    typeof input.file !== 'string' ||
    !input.file.trim() ||
    input.file.length > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxFileLength ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean' ||
    !input.interpolation ||
    typeof input.interpolation.prefix !== 'string' ||
    typeof input.interpolation.suffix !== 'string' ||
    !Array.isArray(input.requiredKeys) ||
    input.requiredKeys.length > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxRequiredKeys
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
      path.length > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxPathDepth
    )
      throw new Error('invalid path');
    for (let i = 0; i < path.length; i++) {
      const segment = path[i];
      if (
        !Object.hasOwn(path, i) ||
        typeof segment !== 'string' ||
        !segment ||
        segment.length > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxPathSegmentLength
      )
        throw new Error('invalid path');
      pathCharacters += segment.length;
    }
    if (pathCharacters > I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxTotalPathCharacters)
      throw new Error('resource limit');
    unique.set(JSON.stringify(path), [...path]);
  }
  const diagnostics: I18nextFormatterChainOrderDiagnostic[] = [];
  let inconclusive = false;
  const append = (diagnostic: I18nextFormatterChainOrderDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  const supportedDelimiters =
    input.interpolation.prefix === '{{' && input.interpolation.suffix === '}}';
  for (const [, path] of [...unique].sort(([a], [b]) => compare(a, b))) {
    const source = lookup(input.source, path);
    const target = lookup(input.target, path);
    if (typeof source === 'object' || typeof target === 'object') {
      append({ code: 'unsupported-syntax', path });
      inconclusive = true;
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
      inconclusive = true;
      continue;
    }
    const chains = (
      items: readonly Occurrence[],
    ): Map<string, { occurrence: Occurrence; count: number }> => {
      const result = new Map<string, { occurrence: Occurrence; count: number }>();
      for (const occurrence of items) {
        const key = JSON.stringify([
          occurrence.escaping,
          occurrence.variable,
          occurrence.formatters,
        ]);
        const entry = result.get(key);
        if (entry) entry.count++;
        else result.set(key, { occurrence, count: 1 });
      }
      return result;
    };
    const from = chains(left),
      to = chains(right);
    const keys = [...new Set([...from.keys(), ...to.keys()])].sort(compare);
    for (const key of keys) {
      const a = from.get(key),
        b = to.get(key);
      const occurrence = a?.occurrence ?? b!.occurrence;
      const details = {
        path,
        variable: occurrence.variable,
        escaping: occurrence.escaping,
        ...(occurrence.formatters.length ? { formatters: occurrence.formatters } : {}),
      };
      const missing = (a?.count ?? 0) - (b?.count ?? 0);
      const added = (b?.count ?? 0) - (a?.count ?? 0);
      for (let i = 0; i < missing; i++) append({ code: 'missing-chain', ...details });
      for (let i = 0; i < added; i++) append({ code: 'added-chain', ...details });
    }
  }
  return {
    file: input.file,
    validatorVersion: I18NEXT_FORMATTER_CHAIN_ORDER_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
