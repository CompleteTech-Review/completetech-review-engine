/** Offline evidence for i18next resource changes across explicit delimiter configurations. */

export const I18NEXT_INTERPOLATION_DELIMITERS_VERSION = '1.0.0';

export const I18NEXT_INTERPOLATION_DELIMITERS_LIMITS = {
  maxRecords: 5_000,
  maxStringLength: 1_024,
  maxMessageLength: 100_000,
  maxVariableLength: 128,
  maxOccurrencesPerMessage: 5_000,
  maxDeclaredVariablesPerMessage: 5_000,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface I18nextInterpolationDelimiterMessage {
  readonly namespace: string;
  readonly message: string;
  readonly text: string;
  /** Variable names the caller knows are supplied at the call site. */
  readonly declaredVariables: readonly string[];
}

export interface I18nextInterpolationDelimitersInput {
  readonly file: string;
  readonly before: readonly I18nextInterpolationDelimiterMessage[];
  readonly after: readonly I18nextInterpolationDelimiterMessage[];
  readonly beforeInterpolation: { readonly prefix: string; readonly suffix: string };
  readonly afterInterpolation: { readonly prefix: string; readonly suffix: string };
}

export type I18nextInterpolationDelimitersDiagnosticCode =
  'variable-became-literal' | 'undeclared-variable' | 'unpaired-message' | 'unsupported-syntax';

export interface I18nextInterpolationDelimitersDiagnostic {
  readonly code: I18nextInterpolationDelimitersDiagnosticCode;
  readonly namespace: string;
  readonly message: string;
  readonly variable?: string;
  readonly count?: number;
  readonly side?: 'before' | 'after';
}

export interface I18nextInterpolationDelimitersResult {
  readonly file: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextInterpolationDelimitersDiagnostic[];
}

type RecordValue = I18nextInterpolationDelimiterMessage & { readonly identity: string };
type Delimiters = { readonly prefix: string; readonly suffix: string };

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function boundedString(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) throw new Error('invalid input');
  if (value.length > I18NEXT_INTERPOLATION_DELIMITERS_LIMITS.maxStringLength)
    throw new Error('resource limit');
  return value;
}

function normalize(raw: unknown, characters: { value: number }): RecordValue[] {
  if (!Array.isArray(raw)) throw new Error('invalid input');
  if (raw.length > I18NEXT_INTERPOLATION_DELIMITERS_LIMITS.maxRecords)
    throw new Error('resource limit');
  const records: RecordValue[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < raw.length; index++) {
    if (!Object.hasOwn(raw, index)) throw new Error('invalid input');
    const item: unknown = raw[index];
    if (!plainObject(item)) throw new Error('invalid input');
    const namespace = boundedString(item.namespace);
    const message = boundedString(item.message);
    if (
      typeof item.text !== 'string' ||
      item.text.length > I18NEXT_INTERPOLATION_DELIMITERS_LIMITS.maxMessageLength
    )
      throw new Error(typeof item.text === 'string' ? 'resource limit' : 'invalid input');
    if (
      !Array.isArray(item.declaredVariables) ||
      item.declaredVariables.length >
        I18NEXT_INTERPOLATION_DELIMITERS_LIMITS.maxDeclaredVariablesPerMessage
    )
      throw new Error('invalid input');
    const declared = new Set<string>();
    for (let i = 0; i < item.declaredVariables.length; i++) {
      if (!Object.hasOwn(item.declaredVariables, i)) throw new Error('invalid input');
      const name = boundedString(item.declaredVariables[i]);
      if (
        !/^[\p{L}\p{M}\p{N}_.$-]+$/u.test(name) ||
        name.length > I18NEXT_INTERPOLATION_DELIMITERS_LIMITS.maxVariableLength
      )
        throw new Error('invalid input');
      declared.add(name);
    }
    characters.value +=
      namespace.length +
      message.length +
      item.text.length +
      [...declared].reduce((sum, value) => sum + value.length, 0);
    if (characters.value > I18NEXT_INTERPOLATION_DELIMITERS_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    const identity = JSON.stringify([namespace, message]);
    if (seen.has(identity)) throw new Error('duplicate message');
    seen.add(identity);
    records.push({
      namespace,
      message,
      text: item.text,
      declaredVariables: [...declared].sort(compare),
      identity,
    });
  }
  return records;
}

function validDelimiters(value: unknown): value is Delimiters {
  if (!plainObject(value) || typeof value.prefix !== 'string' || typeof value.suffix !== 'string')
    return false;
  const parts = [value.prefix, value.suffix];
  return (
    parts.every((part) => part.length > 0 && part.length <= 16 && !/[\s\p{Cc}]/u.test(part)) &&
    value.prefix !== value.suffix
  );
}

function configurationsAreUnambiguous(a: Delimiters, b: Delimiters): boolean {
  const parts = [a.prefix, a.suffix, b.prefix, b.suffix];
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) {
      if (
        parts[i] === parts[j] ||
        parts[i]!.startsWith(parts[j]!) ||
        parts[j]!.startsWith(parts[i]!)
      )
        return false;
    }
  return true;
}

function parse(text: string, delimiters: Delimiters): Map<string, number> | undefined {
  const { prefix, suffix } = delimiters;
  const result = new Map<string, number>();
  let position = 0;
  while (position < text.length) {
    const open = text.indexOf(prefix, position);
    const close = text.indexOf(suffix, position);
    if (close !== -1 && (open === -1 || close < open)) return undefined;
    if (open === -1) break;
    const end = text.indexOf(suffix, open + prefix.length);
    if (end === -1) return undefined;
    const body = text.slice(open + prefix.length, end);
    if (body.includes(prefix) || body.includes(suffix) || /[\r\n\u2028\u2029]/u.test(body))
      return undefined;
    const name = body.trim();
    if (
      name.length === 0 ||
      name.length > I18NEXT_INTERPOLATION_DELIMITERS_LIMITS.maxVariableLength ||
      !/^[\p{L}\p{M}\p{N}_.$-]+$/u.test(name)
    )
      return undefined;
    const count = (result.get(name) ?? 0) + 1;
    if (count > I18NEXT_INTERPOLATION_DELIMITERS_LIMITS.maxOccurrencesPerMessage) return undefined;
    result.set(name, count);
    position = end + suffix.length;
  }
  return result;
}

export function compareI18nextInterpolationDelimiters(
  input: I18nextInterpolationDelimitersInput,
): I18nextInterpolationDelimitersResult {
  if (!plainObject(input)) throw new Error('invalid input');
  const file = boundedString(input.file);
  if (!validDelimiters(input.beforeInterpolation) || !validDelimiters(input.afterInterpolation))
    throw new Error('invalid input');
  const beforeDelimiters = input.beforeInterpolation;
  const afterDelimiters = input.afterInterpolation;
  const characters = {
    value:
      file.length +
      beforeDelimiters.prefix.length +
      beforeDelimiters.suffix.length +
      afterDelimiters.prefix.length +
      afterDelimiters.suffix.length,
  };
  const before = normalize(input.before, characters);
  const after = normalize(input.after, characters);
  const left = new Map(before.map((record) => [record.identity, record]));
  const right = new Map(after.map((record) => [record.identity, record]));
  const diagnostics: I18nextInterpolationDelimitersDiagnostic[] = [];
  let inconclusive = false;
  const append = (diagnostic: I18nextInterpolationDelimitersDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_INTERPOLATION_DELIMITERS_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  const unambiguous = configurationsAreUnambiguous(beforeDelimiters, afterDelimiters);
  for (const identity of [...new Set([...left.keys(), ...right.keys()])].sort(compare)) {
    const from = left.get(identity);
    const to = right.get(identity);
    const record = from ?? to!;
    if (!from || !to) {
      append({
        code: 'unpaired-message',
        namespace: record.namespace,
        message: record.message,
        side: from ? 'before' : 'after',
      });
      continue;
    }
    if (!unambiguous) {
      inconclusive = true;
      append({ code: 'unsupported-syntax', namespace: record.namespace, message: record.message });
      continue;
    }
    const oldTokens = parse(from.text, beforeDelimiters);
    const newTokens = parse(to.text, afterDelimiters);
    if (!oldTokens || !newTokens) {
      inconclusive = true;
      append({ code: 'unsupported-syntax', namespace: record.namespace, message: record.message });
      continue;
    }
    const oldNames = [...oldTokens.keys()].sort(compare);
    for (const name of oldNames) {
      const lost = oldTokens.get(name)! - (newTokens.get(name) ?? 0);
      if (lost > 0)
        append({
          code: 'variable-became-literal',
          namespace: record.namespace,
          message: record.message,
          variable: name,
          count: lost,
        });
    }
    const declared = new Set(to.declaredVariables);
    for (const name of [...newTokens.keys()].sort(compare)) {
      const added = newTokens.get(name)! - (oldTokens.get(name) ?? 0);
      if (added > 0 && !declared.has(name))
        append({
          code: 'undeclared-variable',
          namespace: record.namespace,
          message: record.message,
          variable: name,
          count: added,
        });
    }
  }
  return {
    file,
    validatorVersion: I18NEXT_INTERPOLATION_DELIMITERS_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
