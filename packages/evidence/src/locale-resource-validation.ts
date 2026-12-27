/** Offline comparison of decoded i18next resources. The caller supplies trusted context. */
export interface LocaleResourceInput {
  readonly file: string;
  readonly source: unknown;
  readonly target: unknown;
  readonly requiredKeys: readonly (readonly string[])[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
  readonly interpolation: { readonly prefix: string; readonly suffix: string };
}

type Code =
  | 'missing-key'
  | 'unknown-key'
  | 'missing-source-key'
  | 'unsupported-syntax'
  | 'missing-variable'
  | 'added-variable';
type Escaping = 'escaped' | 'unescaped';
export interface LocaleDiagnostic {
  readonly code: Code;
  readonly path: readonly string[];
  readonly variable?: string;
  readonly escaping?: Escaping;
}

const VERSION = '1.0.0';
type Tree = { readonly [key: string]: string | Tree };

function validateTree(root: unknown): asserts root is Tree {
  let nodes = 0;
  let characters = 0;
  const seen = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (++nodes > 20000 || depth > 32) throw new Error('resource limit');
    if (typeof value === 'string') {
      characters += value.length;
      if (value.length > 100000 || characters > 1000000) throw new Error('resource limit');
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
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Object.getOwnPropertySymbols(value).length) throw new Error('invalid resource tree');
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (!key || key.length > 1024 || !descriptor.enumerable || !('value' in descriptor))
        throw new Error('invalid resource tree');
      characters += key.length;
      if (characters > 1000000) throw new Error('resource limit');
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

// This deliberately accepts only simple default interpolation, not formatters,
// nesting, or malformed braces. Unsupported constructs must not imply a gap.
function variables(text: string): Map<string, Escaping> | undefined {
  if (text.includes('$t(')) return undefined;
  const result = new Map<string, Escaping>();
  let position = 0;
  while (position < text.length) {
    const start = text.indexOf('{{', position);
    const stray = text.indexOf('}}', position);
    if (stray !== -1 && (start === -1 || stray < start)) return undefined;
    const plain = text.slice(position, start === -1 ? text.length : start);
    if (/[{}]/.test(plain)) return undefined;
    if (start === -1) break;
    const end = text.indexOf('}}', start + 2);
    if (end === -1) return undefined;
    const contents = text.slice(start + 2, end);
    if (/[\n\r\u2028\u2029]/.test(contents)) return undefined;
    const unescaped = contents.startsWith('-');
    const name = (unescaped ? contents.slice(1) : contents).trim();
    if (!name || name.length > 1024 || !/^[\p{L}\p{M}\p{N}_.$]+$/u.test(name)) return undefined;
    const escaping: Escaping = unescaped ? 'unescaped' : 'escaped';
    const key = `${escaping}\0${name}`;
    if (!result.has(key) && result.size >= 5000) return undefined;
    result.set(key, escaping);
    position = end + 2;
  }
  return result;
}

export function compareLocaleResources(input: LocaleResourceInput): {
  readonly file: string;
  readonly validatorVersion: string;
  readonly diagnostics: readonly LocaleDiagnostic[];
} {
  if (
    !input ||
    typeof input.file !== 'string' ||
    !input.file.trim() ||
    input.file.length > 1024 ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean' ||
    !input.interpolation ||
    typeof input.interpolation.prefix !== 'string' ||
    typeof input.interpolation.suffix !== 'string' ||
    !Array.isArray(input.requiredKeys) ||
    input.requiredKeys.length > 5000
  )
    throw new Error('invalid input');
  validateTree(input.source);
  validateTree(input.target);
  const unique = new Map<string, readonly string[]>();
  let pathCharacters = 0;
  for (const path of input.requiredKeys) {
    if (!Array.isArray(path) || path.length === 0 || path.length > 32)
      throw new Error('invalid path');
    for (let i = 0; i < path.length; i++) {
      if (
        !Object.hasOwn(path, i) ||
        typeof path[i] !== 'string' ||
        !path[i] ||
        path[i]!.length > 1024
      )
        throw new Error('invalid path');
      pathCharacters += path[i]!.length;
    }
    if (pathCharacters > 1000000) throw new Error('resource limit');
    unique.set(JSON.stringify(path), [...path]);
  }
  const diagnostics: LocaleDiagnostic[] = [];
  function append(diagnostic: LocaleDiagnostic): void {
    if (diagnostics.length >= 20000) throw new Error('resource limit');
    diagnostics.push(diagnostic);
  }
  const supported = input.interpolation.prefix === '{{' && input.interpolation.suffix === '}}';
  for (const [, path] of [...unique].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const source = lookup(input.source, path);
    const target = lookup(input.target, path);
    if (typeof source === 'object' || typeof target === 'object') {
      append({ code: 'unsupported-syntax', path });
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
    const from = supported ? variables(source) : undefined;
    const to = supported ? variables(target) : undefined;
    if (!from || !to) {
      append({ code: 'unsupported-syntax', path });
      continue;
    }
    for (const [code, left, right] of [
      ['missing-variable', from, to],
      ['added-variable', to, from],
    ] as const) {
      for (const key of [...left.keys()].sort((a, b) => {
        const nameA = a.slice(a.indexOf('\0') + 1);
        const nameB = b.slice(b.indexOf('\0') + 1);
        return nameA < nameB ? -1 : nameA > nameB ? 1 : a < b ? -1 : a > b ? 1 : 0;
      })) {
        if (!right.has(key)) {
          const [escaping, variable] = key.split('\0') as [Escaping, string];
          append({ code, path, variable, escaping });
        }
      }
    }
  }
  return { file: input.file, validatorVersion: VERSION, diagnostics };
}
