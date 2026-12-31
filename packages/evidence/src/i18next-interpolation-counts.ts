/** Offline comparison of repeated default i18next interpolation variable uses. */

export const I18NEXT_INTERPOLATION_COUNTS_VERSION = '1.0.0';

export const I18NEXT_INTERPOLATION_COUNTS_LIMITS = {
  maxRecords: 5_000,
  maxStringLength: 1_024,
  maxMessageLength: 100_000,
  maxVariableLength: 1_024,
  maxOccurrencesPerMessage: 5_000,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface I18nextInterpolationMessage {
  readonly namespace: string;
  readonly message: string;
  /** Caller-assigned identity for an explicitly paired source/target branch. */
  readonly branch: string;
  readonly text: string;
}

export interface I18nextInterpolationCountsInput {
  readonly file: string;
  readonly source: readonly I18nextInterpolationMessage[];
  readonly target: readonly I18nextInterpolationMessage[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type I18nextInterpolationCountsDiagnosticCode =
  'count-changed' | 'unpaired-branch' | 'unresolved-occurrences';

export interface I18nextInterpolationCountsDiagnostic {
  readonly code: I18nextInterpolationCountsDiagnosticCode;
  readonly namespace: string;
  readonly message: string;
  readonly branch: string;
  readonly variable?: string;
  readonly sourceCount?: number;
  readonly targetCount?: number;
  readonly sourceLocations?: readonly number[];
  readonly targetLocations?: readonly number[];
  readonly side?: 'source' | 'target';
}

export interface I18nextInterpolationCountsResult {
  readonly file: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextInterpolationCountsDiagnostic[];
}

type Occurrence = { readonly variable: string; readonly offset: number };
type RecordValue = I18nextInterpolationMessage & { readonly identity: string };
type Counts = Map<string, number[]>;

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function string(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) throw new Error('invalid input');
  if (value.length > I18NEXT_INTERPOLATION_COUNTS_LIMITS.maxStringLength)
    throw new Error('resource limit');
  return value;
}

function normalize(raw: unknown): RecordValue[] {
  if (!Array.isArray(raw)) throw new Error('invalid input');
  if (raw.length > I18NEXT_INTERPOLATION_COUNTS_LIMITS.maxRecords)
    throw new Error('resource limit');
  const result: RecordValue[] = [];
  const seen = new Set<string>();
  let characters = 0;
  for (let index = 0; index < raw.length; index++) {
    if (!Object.hasOwn(raw, index)) throw new Error('invalid input');
    const item: unknown = raw[index];
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) ||
      Object.getOwnPropertySymbols(item).length
    )
      throw new Error('invalid input');
    const record = item as Record<string, unknown>;
    const namespace = string(record.namespace);
    const message = string(record.message);
    const branch = string(record.branch);
    if (typeof record.text !== 'string') throw new Error('invalid input');
    if (record.text.length > I18NEXT_INTERPOLATION_COUNTS_LIMITS.maxMessageLength)
      throw new Error('resource limit');
    characters += namespace.length + message.length + branch.length + record.text.length;
    if (characters > I18NEXT_INTERPOLATION_COUNTS_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    const identity = JSON.stringify([namespace, message, branch]);
    if (seen.has(identity)) throw new Error('duplicate message branch');
    seen.add(identity);
    result.push({ namespace, message, branch, text: record.text, identity });
  }
  return result;
}

function parse(text: string): Occurrence[] | undefined {
  if (text.includes('$t(')) return undefined;
  const result: Occurrence[] = [];
  let position = 0;
  while (position < text.length) {
    const start = text.indexOf('{{', position);
    const stray = text.indexOf('}}', position);
    if (stray !== -1 && (start === -1 || stray < start)) return undefined;
    if (start === -1) {
      if (/[{}]/.test(text.slice(position))) return undefined;
      break;
    }
    if (/[{}]/.test(text.slice(position, start))) return undefined;
    const end = text.indexOf('}}', start + 2);
    if (end === -1) return undefined;
    const body = text.slice(start + 2, end).trim();
    if (
      !/^[\p{L}\p{M}\p{N}_.$]+$/u.test(body) ||
      body.length > I18NEXT_INTERPOLATION_COUNTS_LIMITS.maxVariableLength
    )
      return undefined;
    result.push({ variable: body, offset: start });
    if (result.length > I18NEXT_INTERPOLATION_COUNTS_LIMITS.maxOccurrencesPerMessage)
      return undefined;
    position = end + 2;
  }
  return result;
}

function byVariable(occurrences: readonly Occurrence[]): Counts {
  const result: Counts = new Map();
  for (const item of occurrences) {
    const locations = result.get(item.variable) ?? [];
    locations.push(item.offset);
    result.set(item.variable, locations);
  }
  return result;
}

export function compareI18nextInterpolationCounts(
  input: I18nextInterpolationCountsInput,
): I18nextInterpolationCountsResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null) ||
    Object.getOwnPropertySymbols(input).length
  )
    throw new Error('invalid input');
  const file = string(input.file);
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  const source = normalize(input.source);
  const target = normalize(input.target);
  const sourceById = new Map(source.map((item) => [item.identity, item]));
  const targetById = new Map(target.map((item) => [item.identity, item]));
  const identities = [...new Set([...sourceById.keys(), ...targetById.keys()])].sort(compare);
  const diagnostics: I18nextInterpolationCountsDiagnostic[] = [];
  let inconclusive = false;
  const append = (item: I18nextInterpolationCountsDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_INTERPOLATION_COUNTS_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(item);
  };

  for (const identity of identities) {
    const left = sourceById.get(identity);
    const right = targetById.get(identity);
    const record = left ?? right!;
    if (!left || !right) {
      const side = left ? 'source' : 'target';
      const complete = left ? input.targetComplete : input.sourceComplete;
      if (!complete) inconclusive = true;
      append({
        code: 'unpaired-branch',
        namespace: record.namespace,
        message: record.message,
        branch: record.branch,
        side,
      });
      continue;
    }
    const leftOccurrences = parse(left.text);
    const rightOccurrences = parse(right.text);
    if (!leftOccurrences || !rightOccurrences) {
      inconclusive = true;
      append({
        code: 'unresolved-occurrences',
        namespace: record.namespace,
        message: record.message,
        branch: record.branch,
      });
      continue;
    }
    const leftCounts = byVariable(leftOccurrences);
    const rightCounts = byVariable(rightOccurrences);
    const variables = [...new Set([...leftCounts.keys(), ...rightCounts.keys()])].sort(compare);
    for (const variable of variables) {
      const sourceLocations = leftCounts.get(variable) ?? [];
      const targetLocations = rightCounts.get(variable) ?? [];
      if (sourceLocations.length === targetLocations.length) continue;
      append({
        code: 'count-changed',
        namespace: record.namespace,
        message: record.message,
        branch: record.branch,
        variable,
        sourceCount: sourceLocations.length,
        targetCount: targetLocations.length,
        sourceLocations,
        targetLocations,
      });
    }
  }
  return {
    file,
    validatorVersion: I18NEXT_INTERPOLATION_COUNTS_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
