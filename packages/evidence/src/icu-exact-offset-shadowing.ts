/** Offline analysis of exact plural selectors shadowing observed category branches. */

import type { FormatJsSourceLocation } from './formatjs-placeholder-parity.js';

export const ICU_EXACT_OFFSET_SHADOWING_VERSION = '1.0.0';
export const ICU_EXACT_OFFSET_SHADOWING_LIMITS = {
  maxMessages: 5000,
  maxSamples: 256,
  maxCategories: 20000,
  maxNodes: 50000,
  maxDepth: 16,
  maxStringLength: 1024,
  maxDiagnostics: 20000,
} as const;

export interface IcuExactOffsetBranch {
  readonly selector: string;
  readonly arguments: readonly IcuExactOffsetArgument[];
}
export interface IcuExactOffsetArgument {
  readonly name: string;
  readonly kind: string;
  readonly offset?: number;
  readonly branches?: readonly IcuExactOffsetBranch[];
}
export interface IcuExactOffsetMessage {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: 'parsed' | 'unavailable' | 'unsupported';
  readonly arguments?: readonly IcuExactOffsetArgument[];
  readonly reason?: string;
}
export interface IcuExactOffsetCategoryObservation {
  readonly side: 'source' | 'target';
  readonly messageId: string;
  readonly path: readonly string[];
  readonly adjustedCount: number;
  readonly category: string;
}
export interface IcuExactOffsetShadowingInput {
  readonly targetLocale: string;
  readonly sampleCounts: readonly number[];
  readonly source: readonly IcuExactOffsetMessage[];
  readonly target: readonly IcuExactOffsetMessage[];
  readonly categories?: readonly IcuExactOffsetCategoryObservation[];
}
export type IcuExactOffsetShadowingDiagnostic =
  | {
      readonly code: 'shadowed-branch-missing-argument';
      readonly messageId: string;
      readonly sourceLocation: FormatJsSourceLocation;
      readonly targetLocation: FormatJsSourceLocation;
      readonly argument: string;
      readonly path: readonly string[];
      readonly sampleCount: number;
      readonly sourceSelector: string;
      readonly targetSelector: string;
      readonly missingArguments: readonly string[];
    }
  | {
      readonly code: 'category-unavailable';
      readonly messageId: string;
      readonly sourceLocation: FormatJsSourceLocation;
      readonly targetLocation: FormatJsSourceLocation;
      readonly argument: string;
      readonly path: readonly string[];
      readonly sampleCount: number;
      readonly side: 'source' | 'target';
      readonly adjustedCount: number;
    };
export interface IcuExactOffsetShadowingResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuExactOffsetShadowingDiagnostic[];
}

type Plain = Record<string, unknown>;
function plain(value: unknown): value is Plain {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}
function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}
function str(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('invalid input');
  if (value.length > ICU_EXACT_OFFSET_SHADOWING_LIMITS.maxStringLength)
    throw new Error('resource limit');
  return value;
}
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('invalid input');
  return value;
}
function loc(value: unknown, seen: Set<object>): FormatJsSourceLocation {
  if (!plain(value) || seen.has(value)) throw new Error('invalid input');
  seen.add(value);
  const file = str(value.file);
  if (!Number.isSafeInteger(value.line) || (value.line as number) < 1)
    throw new Error('invalid input');
  if (
    value.column !== undefined &&
    (!Number.isSafeInteger(value.column) || (value.column as number) < 1)
  )
    throw new Error('invalid input');
  return value.column === undefined
    ? { file, line: value.line as number }
    : { file, line: value.line as number, column: value.column as number };
}
interface Plural {
  name: string;
  path: string[];
  offset: number;
  branches: Map<string, Set<string>>;
}
interface Message {
  id: string;
  location: FormatJsSourceLocation;
  status: IcuExactOffsetMessage['status'];
  plurals: Map<string, Plural>;
}
function inventory(raw: unknown, seen: Set<object>): Map<string, Message> {
  dense(raw);
  if (raw.length > ICU_EXACT_OFFSET_SHADOWING_LIMITS.maxMessages) throw new Error('resource limit');
  const messages = new Map<string, Message>();
  let nodes = 0;
  const walk = (
    args: unknown,
    parent: readonly string[],
    depth: number,
    out: Map<string, Plural>,
  ): void => {
    if (depth > ICU_EXACT_OFFSET_SHADOWING_LIMITS.maxDepth) throw new Error('resource limit');
    dense(args);
    for (const entry of args) {
      if (++nodes > ICU_EXACT_OFFSET_SHADOWING_LIMITS.maxNodes) throw new Error('resource limit');
      if (!plain(entry) || seen.has(entry)) throw new Error('invalid input');
      seen.add(entry);
      const name = str(entry.name);
      const kind = str(entry.kind);
      const path = [...parent, name];
      if (kind === 'plural' || kind === 'selectordinal') {
        const offset = entry.offset === undefined ? 0 : integer(entry.offset);
        if (entry.branches === undefined) throw new Error('invalid input');
        dense(entry.branches);
        const branches = new Map<string, Set<string>>();
        for (const rawBranch of entry.branches) {
          if (++nodes > ICU_EXACT_OFFSET_SHADOWING_LIMITS.maxNodes)
            throw new Error('resource limit');
          if (!plain(rawBranch) || seen.has(rawBranch)) throw new Error('invalid input');
          seen.add(rawBranch);
          const selector = str(rawBranch.selector);
          if (branches.has(selector)) throw new Error('invalid input');
          dense(rawBranch.arguments);
          branches.set(
            selector,
            new Set(
              rawBranch.arguments.map((arg) => {
                if (!plain(arg)) throw new Error('invalid input');
                return str(arg.name);
              }),
            ),
          );
          walk(rawBranch.arguments, [...path, selector], depth + 1, out);
        }
        const key = JSON.stringify(path);
        if (out.has(key)) throw new Error('invalid input');
        out.set(key, { name, path, offset, branches });
      } else if (entry.offset !== undefined) throw new Error('invalid input');
      if (
        entry.branches !== undefined &&
        kind !== 'plural' &&
        kind !== 'selectordinal' &&
        kind !== 'select'
      )
        throw new Error('invalid input');
      if (entry.branches !== undefined && kind === 'select') {
        dense(entry.branches);
        for (const rawBranch of entry.branches) {
          if (++nodes > ICU_EXACT_OFFSET_SHADOWING_LIMITS.maxNodes)
            throw new Error('resource limit');
          if (!plain(rawBranch) || seen.has(rawBranch)) throw new Error('invalid input');
          seen.add(rawBranch);
          str(rawBranch.selector);
          walk(rawBranch.arguments, [...path, str(rawBranch.selector)], depth + 1, out);
        }
      }
    }
  };
  for (const item of raw) {
    if (!plain(item) || seen.has(item)) throw new Error('invalid input');
    seen.add(item);
    const id = typeof item.id === 'string' ? item.id : str(item.id);
    if (id.length > ICU_EXACT_OFFSET_SHADOWING_LIMITS.maxStringLength || messages.has(id))
      throw new Error('invalid input');
    const location = loc(item.location, seen);
    if (!['parsed', 'unavailable', 'unsupported'].includes(String(item.status)))
      throw new Error('invalid input');
    const plurals = new Map<string, Plural>();
    if (item.status === 'parsed') {
      if (item.arguments === undefined) throw new Error('invalid input');
      walk(item.arguments, [], 0, plurals);
    } else if (item.arguments !== undefined) throw new Error('invalid input');
    messages.set(id, { id, location, status: item.status as Message['status'], plurals });
  }
  return messages;
}

export function analyzeIcuExactOffsetShadowing(
  input: IcuExactOffsetShadowingInput,
): IcuExactOffsetShadowingResult {
  if (!plain(input)) throw new Error('invalid input');
  const targetLocale = str(input.targetLocale);
  dense(input.sampleCounts);
  if (input.sampleCounts.length > ICU_EXACT_OFFSET_SHADOWING_LIMITS.maxSamples)
    throw new Error('resource limit');
  const samples = input.sampleCounts.map(integer);
  const seen = new Set<object>();
  const source = inventory(input.source, seen);
  const target = inventory(input.target, seen);
  const categories = input.categories ?? [];
  dense(categories);
  if (categories.length > ICU_EXACT_OFFSET_SHADOWING_LIMITS.maxCategories)
    throw new Error('resource limit');
  const categoryMap = new Map<string, string>();
  for (const raw of categories) {
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    if (raw.side !== 'source' && raw.side !== 'target') throw new Error('invalid input');
    const id = str(raw.messageId);
    dense(raw.path);
    const path = raw.path.map(str);
    const count = integer(raw.adjustedCount);
    const category = str(raw.category);
    const key = JSON.stringify([raw.side, id, path, count]);
    if (categoryMap.has(key)) throw new Error('invalid input');
    categoryMap.set(key, category);
  }
  const diagnostics: IcuExactOffsetShadowingDiagnostic[] = [];
  const categoryNeeded = new Set<string>();
  const append = (diagnostic: IcuExactOffsetShadowingDiagnostic) => {
    if (diagnostics.length >= ICU_EXACT_OFFSET_SHADOWING_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  for (const id of [...new Set([...source.keys(), ...target.keys()])].sort()) {
    const left = source.get(id);
    const right = target.get(id);
    if (!left || !right || left.status !== 'parsed' || right.status !== 'parsed') continue;
    for (const key of [...left.plurals.keys()].filter((entry) => right.plurals.has(entry)).sort()) {
      const a = left.plurals.get(key)!;
      const b = right.plurals.get(key)!;
      for (const count of [...new Set(samples)].sort((x, y) => x - y)) {
        const sourceExact = a.branches.has(`=${count}`) ? `=${count}` : undefined;
        const targetExact = b.branches.has(`=${count}`) ? `=${count}` : undefined;
        const resolve = (
          side: 'source' | 'target',
          message: Message,
          plural: Plural,
          exact: string | undefined,
        ) => {
          if (exact) return exact;
          const adjustedCount = count - plural.offset;
          const categoryKey = JSON.stringify([side, id, plural.path, adjustedCount]);
          const category = categoryMap.get(categoryKey);
          if (!category) {
            if (!categoryNeeded.has(`${categoryKey}:${count}`)) {
              categoryNeeded.add(`${categoryKey}:${count}`);
              append({
                code: 'category-unavailable',
                messageId: id,
                sourceLocation: left.location,
                targetLocation: right.location,
                argument: plural.name,
                path: plural.path,
                sampleCount: count,
                side,
                adjustedCount,
              });
            }
            return undefined;
          }
          return plural.branches.has(category)
            ? category
            : plural.branches.has('other')
              ? 'other'
              : undefined;
        };
        const sourceSelector = resolve('source', left, a, sourceExact);
        const targetSelector = resolve('target', right, b, targetExact);
        if (!sourceSelector || !targetSelector) continue;
        const required = a.branches.get(sourceSelector) ?? new Set<string>();
        const present = b.branches.get(targetSelector) ?? new Set<string>();
        const missingArguments = [...required].filter((name) => !present.has(name)).sort();
        if (missingArguments.length)
          append({
            code: 'shadowed-branch-missing-argument',
            messageId: id,
            sourceLocation: left.location,
            targetLocation: right.location,
            argument: a.name,
            path: a.path,
            sampleCount: count,
            sourceSelector,
            targetSelector,
            missingArguments,
          });
      }
    }
  }
  return {
    targetLocale,
    validatorVersion: ICU_EXACT_OFFSET_SHADOWING_VERSION,
    evidenceLevel: 'static_tool',
    status: diagnostics.some((d) => d.code === 'category-unavailable') ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
