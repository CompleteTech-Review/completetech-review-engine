/** Offline comparison of a deliberately small i18next inline option grammar. */

export const I18NEXT_FORMATTER_OPTIONS_VERSION = '1.0.0';
export const I18NEXT_FORMATTER_OPTIONS_LIMITS = {
  maxTreeNodes: 20_000,
  maxTreeDepth: 32,
  maxValueLength: 100_000,
  maxKeyLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxRequiredKeys: 5_000,
  maxPathDepth: 32,
  maxPathSegmentLength: 1_024,
  maxFileLength: 1_024,
  maxOccurrencesPerMessage: 5_000,
  maxDiagnostics: 20_000,
} as const;

export interface I18nextFormatterOptionsInput {
  readonly file: string;
  readonly source: unknown;
  readonly target: unknown;
  readonly requiredKeys: readonly (readonly string[])[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
  readonly interpolation: { readonly prefix: string; readonly suffix: string };
}

export type I18nextFormatterOptionsDiagnostic =
  | {
      readonly code: 'missing-key' | 'missing-source-key' | 'unknown-key' | 'unsupported-syntax';
      readonly path: readonly string[];
    }
  | {
      readonly code: 'changed-option';
      readonly path: readonly string[];
      readonly variable: string;
      readonly formatter: string;
      readonly option: 'currency' | 'unit';
      readonly sourceValue: string;
      readonly targetValue: string;
    }
  | {
      readonly code: 'missing-option' | 'added-option';
      readonly path: readonly string[];
      readonly variable: string;
      readonly formatter: string;
      readonly option: 'currency' | 'unit';
      readonly value: string;
    };

export interface I18nextFormatterOptionsResult {
  readonly file: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextFormatterOptionsDiagnostic[];
}

type Tree = { readonly [key: string]: string | Tree };
type OptionName = 'currency' | 'unit';
type Occurrence = {
  variable: string;
  escaping: 'escaped' | 'unescaped';
  formatter: string;
  options: Readonly<Partial<Record<OptionName, string>>>;
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validateTree(root: unknown): asserts root is Tree {
  let nodes = 0;
  let chars = 0;
  const seen = new Set<object>();
  const visit = (v: unknown, depth: number): void => {
    if (
      ++nodes > I18NEXT_FORMATTER_OPTIONS_LIMITS.maxTreeNodes ||
      depth > I18NEXT_FORMATTER_OPTIONS_LIMITS.maxTreeDepth
    )
      throw Error('resource limit');
    if (typeof v === 'string') {
      chars += v.length;
      if (
        v.length > I18NEXT_FORMATTER_OPTIONS_LIMITS.maxValueLength ||
        chars > I18NEXT_FORMATTER_OPTIONS_LIMITS.maxTotalCharacters
      )
        throw Error('resource limit');
      return;
    }
    if (
      !v ||
      typeof v !== 'object' ||
      Array.isArray(v) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(v)) ||
      seen.has(v)
    )
      throw Error('invalid resource tree');
    seen.add(v);
    if (Object.getOwnPropertySymbols(v).length) throw Error('invalid resource tree');
    for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(v))) {
      if (
        !key ||
        key.length > I18NEXT_FORMATTER_OPTIONS_LIMITS.maxKeyLength ||
        !d.enumerable ||
        !('value' in d)
      )
        throw Error('invalid resource tree');
      chars += key.length;
      if (chars > I18NEXT_FORMATTER_OPTIONS_LIMITS.maxTotalCharacters)
        throw Error('resource limit');
      visit(d.value, depth + 1);
    }
  };
  if (!root || typeof root !== 'object' || Array.isArray(root))
    throw Error('invalid resource tree');
  visit(root, 0);
}

function lookup(tree: Tree, path: readonly string[]): string | Tree | undefined {
  let value: string | Tree = tree;
  for (const segment of path) {
    if (typeof value === 'string' || !Object.hasOwn(value, segment)) return undefined;
    value = value[segment]!;
  }
  return value;
}

// Grammar: {{[ - ]variable, formatter[(currency: literal, unit: literal)]}}.
// Literals are bare ASCII identifiers or single/double quoted strings without escapes.
function parse(text: string): Occurrence[] | undefined {
  if (text.includes('$t(')) return undefined;
  const result: Occurrence[] = [];
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf('{{', pos);
    const stray = text.indexOf('}}', pos);
    if (stray !== -1 && (start === -1 || stray < start)) return undefined;
    if (/[{}]/.test(text.slice(pos, start < 0 ? text.length : start))) return undefined;
    if (start < 0) break;
    const end = text.indexOf('}}', start + 2);
    if (end < 0) return undefined;
    const body = text.slice(start + 2, end);
    if (/[\n\r\u2028\u2029{}]/.test(body)) return undefined;
    const m =
      /^\s*(-?)\s*([\p{L}\p{M}\p{N}_.$]+)\s*,\s*([\p{L}\p{M}\p{N}_-]+)\s*(?:\((.*)\))?\s*$/u.exec(
        body,
      );
    if (!m) return undefined;
    const options: Partial<Record<OptionName, string>> = {};
    const raw = m[4];
    if (raw !== undefined) {
      if (!raw.trim()) return undefined;
      for (const entry of raw.split(',')) {
        const opt =
          /^\s*(currency|unit)\s*:\s*(?:([A-Za-z0-9_-]+)|"([^"\\]*)"|'([^'\\]*)')\s*$/.exec(entry);
        if (!opt || Object.hasOwn(options, opt[1]!)) return undefined;
        options[opt[1] as OptionName] = opt[2] ?? opt[3] ?? opt[4]!;
      }
    }
    result.push({
      variable: m[2]!,
      escaping: m[1] ? 'unescaped' : 'escaped',
      formatter: m[3]!,
      options,
    });
    if (result.length > I18NEXT_FORMATTER_OPTIONS_LIMITS.maxOccurrencesPerMessage) return undefined;
    pos = end + 2;
  }
  return result;
}

export function compareI18nextFormatterOptions(
  input: I18nextFormatterOptionsInput,
): I18nextFormatterOptionsResult {
  if (
    !input ||
    typeof input.file !== 'string' ||
    !input.file.trim() ||
    input.file.length > I18NEXT_FORMATTER_OPTIONS_LIMITS.maxFileLength ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean' ||
    !input.interpolation ||
    typeof input.interpolation.prefix !== 'string' ||
    typeof input.interpolation.suffix !== 'string' ||
    !Array.isArray(input.requiredKeys) ||
    input.requiredKeys.length > I18NEXT_FORMATTER_OPTIONS_LIMITS.maxRequiredKeys
  )
    throw Error('invalid input');
  validateTree(input.source);
  validateTree(input.target);
  const paths = new Map<string, readonly string[]>();
  for (const p of input.requiredKeys) {
    if (
      !Array.isArray(p) ||
      p.length < 1 ||
      p.length > I18NEXT_FORMATTER_OPTIONS_LIMITS.maxPathDepth ||
      p.some(
        (s) =>
          typeof s !== 'string' ||
          !s ||
          s.length > I18NEXT_FORMATTER_OPTIONS_LIMITS.maxPathSegmentLength,
      )
    )
      throw Error('invalid path');
    paths.set(JSON.stringify(p), [...p]);
  }
  const diagnostics: I18nextFormatterOptionsDiagnostic[] = [];
  let status: I18nextFormatterOptionsResult['status'] = 'checked';
  const add = (d: I18nextFormatterOptionsDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_FORMATTER_OPTIONS_LIMITS.maxDiagnostics)
      throw Error('resource limit');
    diagnostics.push(d);
  };
  for (const [, path] of [...paths].sort(([a], [b]) => cmp(a, b))) {
    const a = lookup(input.source, path);
    const b = lookup(input.target, path);
    if (typeof a === 'object' || typeof b === 'object') {
      add({ code: 'unsupported-syntax', path });
      status = 'inconclusive';
      continue;
    }
    if (a === undefined) {
      add({ code: input.sourceComplete ? 'missing-source-key' : 'unknown-key', path });
      if (!input.sourceComplete) status = 'inconclusive';
      continue;
    }
    if (b === undefined) {
      add({ code: input.targetComplete ? 'missing-key' : 'unknown-key', path });
      if (!input.targetComplete) status = 'inconclusive';
      continue;
    }
    const left =
      input.interpolation.prefix === '{{' && input.interpolation.suffix === '}}'
        ? parse(a)
        : undefined;
    const right =
      input.interpolation.prefix === '{{' && input.interpolation.suffix === '}}'
        ? parse(b)
        : undefined;
    if (!left || !right) {
      add({ code: 'unsupported-syntax', path });
      status = 'inconclusive';
      continue;
    }
    const groups = (xs: Occurrence[]) => {
      const map = new Map<string, Occurrence[]>();
      for (const x of xs) {
        const id = `${x.escaping}\0${x.variable}\0${x.formatter}`;
        map.set(id, [...(map.get(id) ?? []), x]);
      }
      return map;
    };
    const l = groups(left);
    const r = groups(right);
    for (const id of [...new Set([...l.keys(), ...r.keys()])].sort(cmp)) {
      const from = [...(l.get(id) ?? [])];
      const to = [...(r.get(id) ?? [])];
      const signature = (x: Occurrence) =>
        JSON.stringify(['currency', 'unit'].map((name) => x.options[name as OptionName] ?? null));
      // Cancel identical occurrences as a multiset before considering a changed pair.
      for (let i = from.length - 1; i >= 0; i--) {
        const j = to.findIndex((x) => signature(x) === signature(from[i]!));
        if (j >= 0) {
          from.splice(i, 1);
          to.splice(j, 1);
        }
      }
      const [escaping, variable, formatter] = id.split('\0') as [
        Occurrence['escaping'],
        string,
        string,
      ];
      if (from.length === 1 && to.length === 1) {
        for (const option of ['currency', 'unit'] as const) {
          const oldValue = from[0]!.options[option];
          const newValue = to[0]!.options[option];
          if (oldValue !== newValue) {
            if (oldValue !== undefined && newValue !== undefined)
              add({
                code: 'changed-option',
                path,
                variable,
                formatter,
                option,
                sourceValue: oldValue,
                targetValue: newValue,
              });
            else if (oldValue !== undefined)
              add({ code: 'missing-option', path, variable, formatter, option, value: oldValue });
            else if (newValue !== undefined)
              add({ code: 'added-option', path, variable, formatter, option, value: newValue });
          }
        }
      } else if (from.length === 1 && to.length === 0) {
        for (const option of ['currency', 'unit'] as const) {
          const value = from[0]!.options[option];
          if (value !== undefined)
            add({ code: 'missing-option', path, variable, formatter, option, value });
        }
      } else if (to.length === 1 && from.length === 0) {
        for (const option of ['currency', 'unit'] as const) {
          const value = to[0]!.options[option];
          if (value !== undefined)
            add({ code: 'added-option', path, variable, formatter, option, value });
        }
      } else if (from.length || to.length) {
        // No positional evidence exists for a one-to-many occurrence change.
        status = 'inconclusive';
        add({ code: 'unsupported-syntax', path });
      }
      void escaping;
    }
  }
  return {
    file: input.file,
    validatorVersion: I18NEXT_FORMATTER_OPTIONS_VERSION,
    evidenceLevel: 'static_tool',
    status,
    diagnostics,
  };
}
