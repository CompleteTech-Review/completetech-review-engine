/** Finds translated ICU selector branches that lose all output-bearing content. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_SELECT_BRANCH_EMPTY_OUTPUT_VERSION = '1.0.0';
export const ICU_SELECT_BRANCH_EMPTY_OUTPUT_LIMITS = FORMATJS_PARITY_LIMITS;

export type IcuOutputNode =
  | { readonly type: 'text'; readonly value: string }
  | { readonly type: 'argument' | 'pound' }
  | { readonly type: 'format'; readonly children?: readonly IcuOutputNode[] }
  | { readonly type: 'rich-text'; readonly children: readonly IcuOutputNode[] }
  | {
      readonly type: 'select' | 'plural' | 'selectordinal';
      readonly name: string;
      readonly branches: readonly IcuOutputBranch[];
    };

export interface IcuOutputBranch {
  readonly selector: string;
  readonly nodes: readonly IcuOutputNode[];
}

export type IcuOutputObservationStatus = 'parsed' | 'unavailable' | 'unsupported';

export interface IcuSelectBranchEmptyOutputObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: IcuOutputObservationStatus;
  /** Required, including [], for parsed messages. */
  readonly nodes?: readonly IcuOutputNode[];
  readonly reason?: string;
}

export interface IcuSelectBranchEmptyOutputInput {
  readonly targetLocale: string;
  readonly source: readonly IcuSelectBranchEmptyOutputObservation[];
  readonly target: readonly IcuSelectBranchEmptyOutputObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type IcuSelectBranchEmptyOutputDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'newly-empty-branch';

export interface IcuSelectBranchEmptyOutputDiagnostic {
  readonly code: IcuSelectBranchEmptyOutputDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly selectorPath?: readonly string[];
  readonly reason?: string;
}

export interface IcuSelectBranchEmptyOutputResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuSelectBranchEmptyOutputDiagnostic[];
}

const limits = ICU_SELECT_BRANCH_EMPTY_OUTPUT_LIMITS;

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function boundedString(value: unknown, max: number, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  if (allowEmpty ? value.length === 0 : !value.trim()) throw new Error('invalid input');
  return value;
}

interface NormalizedObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: IcuOutputObservationStatus;
  readonly reason?: string;
  readonly nodes?: readonly IcuOutputNode[];
}

function validateInventory(raw: unknown, seen: Set<object>): Map<string, NormalizedObservation> {
  dense(raw);
  if (raw.length > limits.maxMessagesPerInventory) throw new Error('resource limit');
  let nodes = 0;
  let chars = 0;
  const count = (value: string) => {
    chars += value.length;
    if (chars > limits.maxTotalCharacters) throw new Error('resource limit');
  };
  const walk = (list: unknown, depth: number): IcuOutputNode[] => {
    dense(list);
    if (depth > limits.maxNestingDepth || list.length > limits.maxArgumentsPerNode)
      throw new Error('resource limit');
    return list.map((rawNode) => {
      if (!plain(rawNode) || seen.has(rawNode)) throw new Error('invalid input');
      seen.add(rawNode);
      if (++nodes > limits.maxNodesPerInventory) throw new Error('resource limit');
      const type = rawNode.type;
      if (type === 'text') {
        const value = boundedString(rawNode.value, limits.maxTotalCharacters, true);
        count(value);
        return { type, value };
      }
      if (type === 'argument' || type === 'pound') return { type };
      if (type === 'format' || type === 'rich-text') {
        if (type === 'format' && rawNode.children === undefined) return { type };
        return { type, children: walk(rawNode.children, depth + 1) };
      }
      if (type === 'select' || type === 'plural' || type === 'selectordinal') {
        const name = boundedString(rawNode.name, limits.maxArgumentNameLength);
        count(name);
        dense(rawNode.branches);
        if (rawNode.branches.length > limits.maxBranchesPerArgument)
          throw new Error('resource limit');
        const selectors = new Set<string>();
        const branches = rawNode.branches.map((rawBranch) => {
          if (!plain(rawBranch) || seen.has(rawBranch)) throw new Error('invalid input');
          seen.add(rawBranch);
          if (++nodes > limits.maxNodesPerInventory) throw new Error('resource limit');
          const selector = boundedString(rawBranch.selector, limits.maxSelectorLength, true);
          count(selector);
          if (selectors.has(selector)) throw new Error('invalid input');
          selectors.add(selector);
          return { selector, nodes: walk(rawBranch.nodes, depth + 1) };
        });
        return { type, name, branches };
      }
      throw new Error('invalid input');
    });
  };
  const result = new Map<string, NormalizedObservation>();
  for (const item of raw) {
    if (!plain(item) || seen.has(item)) throw new Error('invalid input');
    seen.add(item);
    if (++nodes > limits.maxNodesPerInventory) throw new Error('resource limit');
    const id = boundedString(item.id, limits.maxMessageIdLength, true);
    count(id);
    if (result.has(id)) throw new Error('duplicate message id');
    if (!plain(item.location) || seen.has(item.location)) throw new Error('invalid input');
    seen.add(item.location);
    const file = boundedString(item.location.file, limits.maxFilePathLength);
    count(file);
    if (!Number.isSafeInteger(item.location.line) || (item.location.line as number) < 1)
      throw new Error('invalid input');
    if (
      item.location.column !== undefined &&
      (!Number.isSafeInteger(item.location.column) || (item.location.column as number) < 1)
    )
      throw new Error('invalid input');
    const location =
      item.location.column === undefined
        ? { file, line: item.location.line as number }
        : { file, line: item.location.line as number, column: item.location.column as number };
    if (item.status !== 'parsed' && item.status !== 'unavailable' && item.status !== 'unsupported')
      throw new Error('invalid input');
    const reason =
      item.reason === undefined
        ? undefined
        : boundedString(item.reason, limits.maxReasonLength, true);
    if (reason !== undefined) count(reason);
    let messageNodes: IcuOutputNode[] | undefined;
    if (item.status === 'parsed') messageNodes = walk(item.nodes, 0);
    else if (item.nodes !== undefined) throw new Error('invalid input');
    result.set(id, {
      id,
      location,
      status: item.status,
      ...(reason !== undefined ? { reason } : {}),
      ...(messageNodes !== undefined ? { nodes: messageNodes } : {}),
    });
  }
  return result;
}

function hasOutput(nodes: readonly IcuOutputNode[]): boolean {
  return nodes.some((node) => {
    if (node.type === 'text') return node.value.trim().length > 0;
    if (node.type === 'argument' || node.type === 'pound') return true;
    if (node.type === 'format' || node.type === 'rich-text') return hasOutput(node.children ?? []);
    if (node.type === 'select' || node.type === 'plural' || node.type === 'selectordinal')
      return node.branches.some((branch) => hasOutput(branch.nodes));
    return false;
  });
}

interface BranchEntry {
  readonly path: readonly string[];
  readonly output: boolean;
}
function collectBranches(
  nodes: readonly IcuOutputNode[],
  prefix: readonly string[],
  out: Map<string, BranchEntry>,
): void {
  for (const node of nodes) {
    if (node.type === 'format' || node.type === 'rich-text')
      collectBranches(node.children ?? [], prefix, out);
    else if (node.type === 'select' || node.type === 'plural' || node.type === 'selectordinal') {
      const selectorPath = [...prefix, node.name];
      for (const branch of node.branches) {
        const path = [...selectorPath, branch.selector];
        out.set(JSON.stringify(path), { path, output: hasOutput(branch.nodes) });
        collectBranches(branch.nodes, path, out);
      }
    }
  }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareIcuSelectBranchEmptyOutput(
  input: IcuSelectBranchEmptyOutputInput,
): IcuSelectBranchEmptyOutputResult {
  if (
    !plain(input) ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean'
  )
    throw new Error('invalid input');
  const targetLocale = boundedString(input.targetLocale, limits.maxLocaleLength);
  const seen = new Set<object>([input]);
  const source = validateInventory(input.source, seen);
  const target = validateInventory(input.target, seen);
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > limits.maxRequiredMessageIds)
    throw new Error('resource limit');
  const ids = new Set<string>();
  for (const id of input.requiredMessageIds) {
    const value = boundedString(id, limits.maxMessageIdLength, true);
    if (ids.has(value)) throw new Error('invalid input');
    ids.add(value);
  }
  const diagnostics: IcuSelectBranchEmptyOutputDiagnostic[] = [];
  let status: 'checked' | 'inconclusive' = 'checked';
  const add = (diagnostic: IcuSelectBranchEmptyOutputDiagnostic) => {
    if (diagnostics.length >= limits.maxDiagnostics) throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  for (const id of [...ids].sort(cmp)) {
    const before = source.get(id);
    const after = target.get(id);
    if (!before) {
      if (input.sourceComplete)
        add({
          code: 'missing-source-message',
          messageId: id,
          ...(after ? { targetLocation: after.location } : {}),
        });
      else {
        status = 'inconclusive';
        add({
          code: 'syntax-unavailable',
          messageId: id,
          reason: 'source-inventory-incomplete',
          ...(after ? { targetLocation: after.location } : {}),
        });
      }
      continue;
    }
    if (!after) {
      if (input.targetComplete)
        add({ code: 'missing-message', messageId: id, sourceLocation: before.location });
      else {
        status = 'inconclusive';
        add({
          code: 'syntax-unavailable',
          messageId: id,
          sourceLocation: before.location,
          reason: 'target-inventory-incomplete',
        });
      }
      continue;
    }
    if (before.status !== 'parsed' || after.status !== 'parsed') {
      status = 'inconclusive';
      const unavailable = before.status === 'unavailable' || after.status === 'unavailable';
      add({
        code: unavailable ? 'syntax-unavailable' : 'unsupported-syntax',
        messageId: id,
        sourceLocation: before.location,
        targetLocation: after.location,
        reason:
          before.reason ??
          after.reason ??
          (before.status !== 'parsed' ? `source-${before.status}` : `target-${after.status}`),
      });
      continue;
    }
    const sourceBranches = new Map<string, BranchEntry>();
    const targetBranches = new Map<string, BranchEntry>();
    collectBranches(before.nodes!, [], sourceBranches);
    collectBranches(after.nodes!, [], targetBranches);
    for (const [key, targetBranch] of [...targetBranches].sort(([a], [b]) => cmp(a, b))) {
      const sourceBranch = sourceBranches.get(key);
      if (sourceBranch?.output && !targetBranch.output)
        add({
          code: 'newly-empty-branch',
          messageId: id,
          sourceLocation: before.location,
          targetLocation: after.location,
          selectorPath: targetBranch.path,
        });
    }
  }
  for (const id of [...source.keys()].filter((value) => !ids.has(value)).sort(cmp))
    add({ code: 'unknown-message', messageId: id, sourceLocation: source.get(id)!.location });
  for (const id of [...target.keys()].filter((value) => !ids.has(value)).sort(cmp))
    add({ code: 'unknown-message', messageId: id, targetLocation: target.get(id)!.location });
  return {
    targetLocale,
    validatorVersion: ICU_SELECT_BRANCH_EMPTY_OUTPUT_VERSION,
    evidenceLevel: 'static_tool',
    status,
    diagnostics,
  };
}
