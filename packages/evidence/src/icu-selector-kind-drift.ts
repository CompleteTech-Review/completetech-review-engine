/** Offline detection of retained ICU plural/selectordinal selector changes. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_SELECTOR_KIND_DRIFT_VERSION = '1.0.0';
export const ICU_SELECTOR_KIND_DRIFT_LIMITS = {
  ...FORMATJS_PARITY_LIMITS,
};

export type IcuSelectorKind = 'plural' | 'selectordinal';
export interface IcuSelectorKindDriftInput {
  readonly targetLocale: string;
  readonly source: readonly FormatJsMessageObservation[];
  readonly target: readonly FormatJsMessageObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}
export interface IcuSelectorKindDriftDiagnostic {
  readonly code:
    | 'missing-message'
    | 'missing-source-message'
    | 'unknown-message'
    | 'syntax-unavailable'
    | 'unsupported-syntax'
    | 'ambiguous-argument'
    | 'selector-kind-changed';
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly argument?: string;
  readonly branchPath?: readonly string[];
  readonly sourceKind?: IcuSelectorKind;
  readonly targetKind?: IcuSelectorKind;
  readonly reason?: string;
}
export interface IcuSelectorKindDriftResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly status: 'checked' | 'inconclusive';
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuSelectorKindDriftDiagnostic[];
}

type Node = { name: string; kind: string; branches?: { selector: string; arguments: Node[] }[] };
type Found = { name: string; kind: IcuSelectorKind; path: string[] };
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const branchKinds = new Set(['plural', 'selectordinal', 'select']);
const supported = new Set(['argument', 'number', 'date', 'time', ...branchKinds]);
const plain = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return (p === Object.prototype || p === null) && Object.getOwnPropertySymbols(v).length === 0;
};
function dense(v: unknown): asserts v is readonly unknown[] {
  if (!Array.isArray(v)) throw new Error('invalid input');
  for (let i = 0; i < v.length; i++) if (!Object.hasOwn(v, i)) throw new Error('invalid input');
}
function string(v: unknown, max: number, empty = false): string {
  if (typeof v !== 'string') throw new Error('invalid input');
  if (v.length > max) throw new Error('resource limit');
  if (!empty && !v.trim()) throw new Error('invalid input');
  return v;
}

function collect(
  raw: unknown,
  addNode: () => void,
  addText: (value: string) => void,
): { found: Found[]; issue?: string } {
  const found: Found[] = [];
  let issue: string | undefined;
  if (raw === undefined) return { found, issue: 'argument metadata unavailable' };
  const walk = (args: unknown, path: string[], depth: number): void => {
    dense(args);
    if (depth > ICU_SELECTOR_KIND_DRIFT_LIMITS.maxNestingDepth) throw new Error('resource limit');
    if (args.length > ICU_SELECTOR_KIND_DRIFT_LIMITS.maxArgumentsPerNode)
      throw new Error('resource limit');
    const identities = new Set<string>();
    const parsed: Node[] = [];
    for (const item of args) {
      addNode();
      if (!plain(item)) throw new Error('invalid input');
      const name = string(item.name, ICU_SELECTOR_KIND_DRIFT_LIMITS.maxArgumentNameLength);
      const kind = string(item.kind, 64);
      addText(name);
      addText(kind);
      if (!supported.has(kind)) {
        issue ??= 'unsupported argument kind';
        continue;
      }
      const identity = JSON.stringify([name, kind]);
      if (identities.has(identity)) issue ??= 'repeated argument identity';
      identities.add(identity);
      if ((kind === 'plural' || kind === 'selectordinal') && item.branches === undefined) {
        issue ??= 'selector branches unavailable';
        continue;
      }
      if (item.branches !== undefined && !branchKinds.has(kind)) {
        issue ??= 'unexpected branches on non-selector';
        continue;
      }
      parsed.push(item as unknown as Node);
    }
    for (const item of parsed) {
      if (item.kind === 'plural' || item.kind === 'selectordinal') {
        found.push({ name: item.name, kind: item.kind, path: [...path] });
      }
      if (item.branches === undefined) continue;
      dense(item.branches);
      if (item.branches.length > ICU_SELECTOR_KIND_DRIFT_LIMITS.maxBranchesPerArgument)
        throw new Error('resource limit');
      const labels = new Set<string>();
      for (const branch of item.branches) {
        addNode();
        if (!plain(branch)) throw new Error('invalid input');
        const selector = string(branch.selector, ICU_SELECTOR_KIND_DRIFT_LIMITS.maxSelectorLength);
        addText(selector);
        if (labels.has(selector)) {
          issue ??= 'repeated branch selector';
          continue;
        }
        labels.add(selector);
      }
      for (const branch of item.branches) {
        if (labels.has(branch.selector)) {
          labels.delete(branch.selector);
          if (branch.arguments === undefined) {
            issue ??= 'branch argument metadata unavailable';
            continue;
          }
          walk(branch.arguments, [...path, item.name, branch.selector], depth + 1);
        }
      }
    }
  };
  walk(raw, [], 0);
  return { found, ...(issue ? { issue } : {}) };
}

export function compareIcuSelectorKindDrift(
  input: IcuSelectorKindDriftInput,
): IcuSelectorKindDriftResult {
  if (!plain(input)) throw new Error('invalid input');
  const targetLocale = string(input.targetLocale, ICU_SELECTOR_KIND_DRIFT_LIMITS.maxLocaleLength);
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  const normalize = (list: unknown): Map<string, FormatJsMessageObservation> => {
    dense(list);
    if (list.length > ICU_SELECTOR_KIND_DRIFT_LIMITS.maxMessagesPerInventory)
      throw new Error('resource limit');
    const map = new Map<string, FormatJsMessageObservation>();
    let nodes = 0;
    let characters = 0;
    const addText = (value: string) => {
      characters += value.length;
      if (characters > ICU_SELECTOR_KIND_DRIFT_LIMITS.maxTotalCharacters)
        throw new Error('resource limit');
    };
    for (const raw of list) {
      nodes++;
      if (!plain(raw)) throw new Error('invalid input');
      const id = string(raw.id, ICU_SELECTOR_KIND_DRIFT_LIMITS.maxMessageIdLength, true);
      addText(id);
      if (map.has(id)) throw new Error('duplicate message id');
      if (
        !plain(raw.location) ||
        !Number.isSafeInteger(raw.location.line) ||
        (raw.location.line as number) < 1
      )
        throw new Error('invalid input');
      const file = string(raw.location.file, ICU_SELECTOR_KIND_DRIFT_LIMITS.maxFilePathLength);
      addText(file);
      if (
        raw.location.column !== undefined &&
        (!Number.isSafeInteger(raw.location.column) || (raw.location.column as number) < 1)
      )
        throw new Error('invalid input');
      if (!['parsed', 'unavailable', 'unsupported'].includes(String(raw.status)))
        throw new Error('invalid input');
      const normalizedLocation: FormatJsSourceLocation = {
        file,
        line: raw.location.line as number,
        ...(raw.location.column === undefined ? {} : { column: raw.location.column as number }),
      };
      map.set(id, {
        id,
        location: normalizedLocation,
        status: raw.status as FormatJsMessageObservation['status'],
        ...(raw.reason === undefined
          ? {}
          : { reason: string(raw.reason, ICU_SELECTOR_KIND_DRIFT_LIMITS.maxReasonLength, true) }),
        ...(raw.arguments === undefined
          ? {}
          : { arguments: raw.arguments as NonNullable<FormatJsMessageObservation['arguments']> }),
      });
      if (raw.status === 'parsed') {
        const count = () => {
          if (++nodes > ICU_SELECTOR_KIND_DRIFT_LIMITS.maxNodesPerInventory)
            throw new Error('resource limit');
        };
        collect(raw.arguments, count, addText);
      }
      if (nodes > ICU_SELECTOR_KIND_DRIFT_LIMITS.maxNodesPerInventory)
        throw new Error('resource limit');
    }
    return map;
  };
  const source = normalize(input.source);
  const target = normalize(input.target);
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_SELECTOR_KIND_DRIFT_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const required = input.requiredMessageIds.map((id) =>
    string(id, ICU_SELECTOR_KIND_DRIFT_LIMITS.maxMessageIdLength, true),
  );
  if (
    required.reduce((total, id) => total + id.length, 0) >
    ICU_SELECTOR_KIND_DRIFT_LIMITS.maxTotalCharacters
  )
    throw new Error('resource limit');
  if (new Set(required).size !== required.length) throw new Error('duplicate required message id');
  const diagnostics: IcuSelectorKindDriftDiagnostic[] = [];
  let inconclusive = false;
  for (const id of [...required].sort(compare)) {
    const a = source.get(id);
    const b = target.get(id);
    if (!a || !b) {
      if (!a && !input.sourceComplete) {
        diagnostics.push({ code: 'unknown-message', messageId: id });
        inconclusive = true;
      } else if (!a) diagnostics.push({ code: 'missing-source-message', messageId: id });
      else if (!input.targetComplete) {
        diagnostics.push({ code: 'unknown-message', messageId: id, sourceLocation: a.location });
        inconclusive = true;
      } else
        diagnostics.push({ code: 'missing-message', messageId: id, sourceLocation: a.location });
      continue;
    }
    if (a.status !== 'parsed' || b.status !== 'parsed') {
      diagnostics.push({
        code:
          a.status === 'unavailable' || b.status === 'unavailable'
            ? 'syntax-unavailable'
            : 'unsupported-syntax',
        messageId: id,
        sourceLocation: a.location,
        targetLocation: b.location,
      });
      inconclusive = true;
      continue;
    }
    const left = collect(
      a.arguments,
      () => {},
      () => {},
    );
    const right = collect(
      b.arguments,
      () => {},
      () => {},
    );
    if (left.issue || right.issue) {
      diagnostics.push({
        code: 'ambiguous-argument',
        messageId: id,
        sourceLocation: a.location,
        targetLocation: b.location,
        reason: left.issue ?? right.issue ?? 'ambiguous metadata',
      });
      inconclusive = true;
      continue;
    }
    const key = (x: Found) => JSON.stringify([x.name, x.path]);
    const groups = (items: Found[]) => {
      const map = new Map<string, Found[]>();
      for (const x of items) map.set(key(x), [...(map.get(key(x)) ?? []), x]);
      return map;
    };
    const l = groups(left.found);
    const r = groups(right.found);
    for (const k of [...new Set([...l.keys(), ...r.keys()])].sort(compare)) {
      const ls = l.get(k) ?? [];
      const rs = r.get(k) ?? [];
      if (ls.length > 1 || rs.length > 1) {
        const ambiguous = ls[0] ?? rs[0];
        diagnostics.push({
          code: 'ambiguous-argument',
          messageId: id,
          sourceLocation: a.location,
          targetLocation: b.location,
          ...(ambiguous ? { argument: ambiguous.name, branchPath: ambiguous.path } : {}),
          reason: 'repeated selector identity',
        });
        inconclusive = true;
      } else if (ls[0] && rs[0] && ls[0].kind !== rs[0].kind) {
        diagnostics.push({
          code: 'selector-kind-changed',
          messageId: id,
          sourceLocation: a.location,
          targetLocation: b.location,
          argument: ls[0].name,
          branchPath: ls[0].path,
          sourceKind: ls[0].kind,
          targetKind: rs[0].kind,
        });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.messageId, b.messageId) ||
      compare(a.branchPath?.join('\0') ?? '', b.branchPath?.join('\0') ?? '') ||
      compare(a.argument ?? '', b.argument ?? '') ||
      compare(a.code, b.code),
  );
  if (diagnostics.length > ICU_SELECTOR_KIND_DRIFT_LIMITS.maxDiagnostics)
    throw new Error('resource limit');
  return {
    targetLocale,
    validatorVersion: ICU_SELECTOR_KIND_DRIFT_VERSION,
    status: inconclusive ? 'inconclusive' : 'checked',
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
