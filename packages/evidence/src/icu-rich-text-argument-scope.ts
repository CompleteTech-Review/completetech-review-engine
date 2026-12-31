/** Offline detection of ICU arguments moving into or out of rich text tags. */

import { ICU_RICH_TEXT_PARITY_LIMITS, type IcuRichTextLocation } from './icu-rich-text-parity.js';

export const ICU_RICH_TEXT_ARGUMENT_SCOPE_VERSION = '1.0.0';

/** Reuses the existing ICU depth, node, and inventory bounds. */
export const ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS = {
  maxMessagesPerInventory: ICU_RICH_TEXT_PARITY_LIMITS.maxMessagesPerInventory,
  maxMessageIdLength: ICU_RICH_TEXT_PARITY_LIMITS.maxMessageIdLength,
  maxIdentifierLength: ICU_RICH_TEXT_PARITY_LIMITS.maxTagIdLength,
  maxFilePathLength: ICU_RICH_TEXT_PARITY_LIMITS.maxFilePathLength,
  maxNodesPerList: ICU_RICH_TEXT_PARITY_LIMITS.maxTagsPerList,
  maxBranchesPerSelector: ICU_RICH_TEXT_PARITY_LIMITS.maxBranchesPerTag,
  maxNestingDepth: ICU_RICH_TEXT_PARITY_LIMITS.maxNestingDepth,
  maxNodesPerInventory: ICU_RICH_TEXT_PARITY_LIMITS.maxNodesPerInventory,
  maxTotalCharacters: ICU_RICH_TEXT_PARITY_LIMITS.maxTotalCharacters,
  maxDiagnostics: ICU_RICH_TEXT_PARITY_LIMITS.maxDiagnostics,
} as const;

export type IcuRichTextScopeSelectorKind = 'plural' | 'select' | 'selectordinal';

export interface IcuRichTextScopeArgumentNode {
  readonly kind: 'argument';
  readonly name: string;
  readonly location?: IcuRichTextLocation;
}

export interface IcuRichTextScopeTagNode {
  readonly kind: 'tag';
  readonly id: string;
  readonly children?: readonly IcuRichTextScopeNode[];
  readonly location?: IcuRichTextLocation;
}

export interface IcuRichTextScopeBranch {
  readonly selector: string;
  readonly children: readonly IcuRichTextScopeNode[];
}

export interface IcuRichTextScopeSelectNode {
  readonly kind: IcuRichTextScopeSelectorKind;
  readonly name: string;
  readonly branches: readonly IcuRichTextScopeBranch[];
  readonly location?: IcuRichTextLocation;
}

export type IcuRichTextScopeNode =
  IcuRichTextScopeArgumentNode | IcuRichTextScopeTagNode | IcuRichTextScopeSelectNode;

export type IcuRichTextArgumentScopeObservationStatus = 'parsed' | 'unavailable' | 'unsupported';

export interface IcuRichTextArgumentScopeObservation {
  readonly messageId: string;
  readonly location: IcuRichTextLocation;
  readonly status: IcuRichTextArgumentScopeObservationStatus;
  /** Required (including []) when status is parsed. */
  readonly nodes?: readonly IcuRichTextScopeNode[];
}

export interface IcuRichTextArgumentScopeInput {
  readonly source: readonly IcuRichTextArgumentScopeObservation[];
  readonly target: readonly IcuRichTextArgumentScopeObservation[];
}

export type IcuRichTextArgumentScopeDiagnosticCode =
  | 'argument-scope-mismatch'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'unmatched-branch'
  | 'ambiguous-branch'
  | 'tag-tree-changed'
  | 'argument-count-changed'
  | 'missing-message'
  | 'missing-source-message';

export interface IcuRichTextArgumentScopeDiagnostic {
  readonly code: IcuRichTextArgumentScopeDiagnosticCode;
  readonly messageId: string;
  readonly argumentName?: string;
  readonly selectorPath?: readonly string[];
  readonly tagPath?: readonly string[];
  readonly branchSelector?: string;
  readonly sourceCount?: number;
  readonly targetCount?: number;
  readonly sourceLocation?: IcuRichTextLocation;
  readonly targetLocation?: IcuRichTextLocation;
}

export interface IcuRichTextArgumentScopeResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuRichTextArgumentScopeDiagnostic[];
}

interface NormalizedObservation {
  readonly status: IcuRichTextArgumentScopeObservationStatus;
  readonly location: IcuRichTextLocation;
  readonly nodes?: readonly IcuRichTextScopeNode[];
}

interface ScopeEntry {
  count: number;
  firstLocation: IcuRichTextLocation;
}

interface ScopedSelector {
  readonly node: IcuRichTextScopeSelectNode;
  readonly tagPath: readonly string[];
}

interface ScopeSnapshot {
  /** Canonical multiset of tag-only structure (ignoring argument placement). */
  readonly tagPaths: string[];
  /** Total counts per argument name in this scope, including selector names but not their branches. */
  readonly totals: Map<string, number>;
  /** Argument counts keyed by tag path (JSON string) -> argument name -> entry. */
  readonly byTagPath: Map<string, Map<string, ScopeEntry>>;
  /** Nested selector nodes indexed by key `${kind}:${name}` at this scope. */
  readonly selectors: Map<string, ScopedSelector[]>;
  /** Selector keys that appeared more than once in this scope (ambiguous). */
  readonly ambiguousSelectors: Set<string>;
}

const INPUT_KEYS = new Set(['source', 'target']);
const OBSERVATION_KEYS = new Set(['messageId', 'location', 'status', 'nodes']);
const LOCATION_KEYS = new Set(['file', 'line', 'column']);
const ARG_KEYS = new Set(['kind', 'name', 'location']);
const TAG_KEYS = new Set(['kind', 'id', 'children', 'location']);
const SELECT_KEYS = new Set(['kind', 'name', 'branches', 'location']);
const BRANCH_KEYS = new Set(['selector', 'children']);

const INCONCLUSIVE_CODES = new Set<IcuRichTextArgumentScopeDiagnosticCode>([
  'syntax-unavailable',
  'unsupported-syntax',
  'unmatched-branch',
  'ambiguous-branch',
  'tag-tree-changed',
  'argument-count-changed',
  'missing-message',
  'missing-source-message',
]);

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function assertAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw new Error('invalid input');
  }
}

function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
  }
}

function str(value: unknown, max: number, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

function validateLocation(raw: unknown, seen: Set<object>): IcuRichTextLocation {
  if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
  seen.add(raw);
  assertAllowedKeys(raw, LOCATION_KEYS);
  const file = str(raw.file, ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxFilePathLength);
  if (typeof raw.line !== 'number' || !Number.isSafeInteger(raw.line) || raw.line < 1) {
    throw new Error('invalid input');
  }
  if (
    raw.column !== undefined &&
    (typeof raw.column !== 'number' || !Number.isSafeInteger(raw.column) || raw.column < 1)
  ) {
    throw new Error('invalid input');
  }
  return raw.column === undefined
    ? { file, line: raw.line }
    : { file, line: raw.line, column: raw.column };
}

function validateInventory(raw: unknown, seen: Set<object>): Map<string, NormalizedObservation> {
  dense(raw);
  if (raw.length > ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxMessagesPerInventory) {
    throw new Error('resource limit');
  }
  let nodes = 0;
  let chars = 0;
  const count = (value: string): void => {
    chars += value.length;
    if (chars > ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  };
  const walk = (list: unknown, depth: number): IcuRichTextScopeNode[] => {
    dense(list);
    if (
      depth > ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxNestingDepth ||
      list.length > ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxNodesPerList
    ) {
      throw new Error('resource limit');
    }
    const out: IcuRichTextScopeNode[] = [];
    for (const entry of list) {
      if (!plain(entry) || seen.has(entry)) throw new Error('invalid input');
      seen.add(entry);
      if (++nodes > ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxNodesPerInventory) {
        throw new Error('resource limit');
      }
      const kind = entry.kind;
      const location =
        entry.location !== undefined ? validateLocation(entry.location, seen) : undefined;
      if (location) count(location.file);
      if (kind === 'argument') {
        assertAllowedKeys(entry, ARG_KEYS);
        const name = str(entry.name, ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxIdentifierLength);
        count(name);
        out.push({ kind: 'argument', name, ...(location ? { location } : {}) });
      } else if (kind === 'tag') {
        assertAllowedKeys(entry, TAG_KEYS);
        const id = str(entry.id, ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxIdentifierLength);
        count(id);
        const children = entry.children !== undefined ? walk(entry.children, depth + 1) : [];
        out.push({ kind: 'tag', id, children, ...(location ? { location } : {}) });
      } else if (kind === 'plural' || kind === 'select' || kind === 'selectordinal') {
        assertAllowedKeys(entry, SELECT_KEYS);
        const name = str(entry.name, ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxIdentifierLength);
        count(name);
        dense(entry.branches);
        if (entry.branches.length > ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxBranchesPerSelector) {
          throw new Error('resource limit');
        }
        const selectors = new Set<string>();
        const branches: IcuRichTextScopeBranch[] = [];
        for (const branch of entry.branches) {
          if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
          seen.add(branch);
          assertAllowedKeys(branch, BRANCH_KEYS);
          const selector = str(
            branch.selector,
            ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxIdentifierLength,
            true,
          );
          count(selector);
          if (selectors.has(selector)) throw new Error('invalid input');
          selectors.add(selector);
          branches.push({ selector, children: walk(branch.children, depth + 1) });
        }
        out.push({ kind, name, branches, ...(location ? { location } : {}) });
      } else {
        throw new Error('invalid input');
      }
    }
    return out;
  };

  const result = new Map<string, NormalizedObservation>();
  for (const item of raw) {
    if (!plain(item) || seen.has(item)) throw new Error('invalid input');
    seen.add(item);
    assertAllowedKeys(item, OBSERVATION_KEYS);
    if (++nodes > ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxNodesPerInventory) {
      throw new Error('resource limit');
    }
    const messageId = str(item.messageId, ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxMessageIdLength);
    count(messageId);
    if (result.has(messageId)) throw new Error('duplicate message id');
    const location = validateLocation(item.location, seen);
    count(location.file);
    const status = item.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported') {
      throw new Error('invalid input');
    }
    let nodesList: readonly IcuRichTextScopeNode[] | undefined;
    if (status === 'parsed') {
      nodesList = walk(item.nodes, 0);
    } else if (item.nodes !== undefined) {
      throw new Error('invalid input');
    }
    result.set(messageId, {
      status,
      location,
      ...(nodesList !== undefined ? { nodes: nodesList } : {}),
    });
  }
  return result;
}

function summarizeScope(
  nodes: readonly IcuRichTextScopeNode[],
  fallbackLocation: IcuRichTextLocation,
  enclosingTagPath: readonly string[],
): ScopeSnapshot {
  const tagPaths: string[] = [];
  const totals = new Map<string, number>();
  const byTagPath = new Map<string, Map<string, ScopeEntry>>();
  const selectors = new Map<string, ScopedSelector[]>();
  const ambiguousSelectors = new Set<string>();

  const walk = (list: readonly IcuRichTextScopeNode[], tagPath: readonly string[]): void => {
    for (const node of list) {
      if (node.kind !== 'tag') {
        totals.set(node.name, (totals.get(node.name) ?? 0) + 1);
        const pathKey = JSON.stringify([...enclosingTagPath, ...tagPath]);
        let scopeArgs = byTagPath.get(pathKey);
        if (!scopeArgs) {
          scopeArgs = new Map();
          byTagPath.set(pathKey, scopeArgs);
        }
        const entry = scopeArgs.get(node.name);
        if (entry) {
          entry.count += 1;
        } else {
          scopeArgs.set(node.name, {
            count: 1,
            firstLocation: node.location ?? fallbackLocation,
          });
        }
      }
      if (node.kind === 'tag') {
        const nextPath = [...tagPath, node.id];
        tagPaths.push(JSON.stringify(nextPath));
        walk(node.children ?? [], nextPath);
      } else if (node.kind !== 'argument') {
        const key = `${node.kind}:${node.name}`;
        const existing = selectors.get(key) ?? [];
        if (existing.length > 0) ambiguousSelectors.add(key);
        existing.push({ node, tagPath: [...enclosingTagPath, ...tagPath] });
        selectors.set(key, existing);
      }
    }
  };

  walk(nodes, []);
  tagPaths.sort(cmp);
  return { tagPaths, totals, byTagPath, selectors, ambiguousSelectors };
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameCounts(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [name, count] of a) {
    if (b.get(name) !== count) return false;
  }
  return true;
}

function compareScopes(
  messageId: string,
  sourceNodes: readonly IcuRichTextScopeNode[],
  targetNodes: readonly IcuRichTextScopeNode[],
  selectorPath: readonly string[],
  sourceTagPath: readonly string[],
  targetTagPath: readonly string[],
  sourceLocation: IcuRichTextLocation,
  targetLocation: IcuRichTextLocation,
  append: (diagnostic: IcuRichTextArgumentScopeDiagnostic) => void,
): void {
  const sourceScope = summarizeScope(sourceNodes, sourceLocation, sourceTagPath);
  const targetScope = summarizeScope(targetNodes, targetLocation, targetTagPath);

  const tagTreeEqual = sameStringList(sourceScope.tagPaths, targetScope.tagPaths);
  const totalsEqual = sameCounts(sourceScope.totals, targetScope.totals);

  if (!tagTreeEqual) {
    append({
      code: 'tag-tree-changed',
      messageId,
      selectorPath,
      sourceLocation,
      targetLocation,
    });
  } else if (!totalsEqual) {
    append({
      code: 'argument-count-changed',
      messageId,
      selectorPath,
      sourceLocation,
      targetLocation,
    });
  } else {
    const allTagPathKeys = [
      ...new Set([...sourceScope.byTagPath.keys(), ...targetScope.byTagPath.keys()]),
    ].sort(cmp);
    for (const pathKey of allTagPathKeys) {
      const sourceArgs = sourceScope.byTagPath.get(pathKey) ?? new Map<string, ScopeEntry>();
      const targetArgs = targetScope.byTagPath.get(pathKey) ?? new Map<string, ScopeEntry>();
      const names = [...new Set([...sourceArgs.keys(), ...targetArgs.keys()])].sort(cmp);
      const tagPath = JSON.parse(pathKey) as string[];
      for (const argumentName of names) {
        const src = sourceArgs.get(argumentName);
        const tgt = targetArgs.get(argumentName);
        const sourceCount = src?.count ?? 0;
        const targetCount = tgt?.count ?? 0;
        if (sourceCount !== targetCount) {
          append({
            code: 'argument-scope-mismatch',
            messageId,
            argumentName,
            selectorPath,
            tagPath,
            sourceCount,
            targetCount,
            sourceLocation: src?.firstLocation ?? sourceLocation,
            targetLocation: tgt?.firstLocation ?? targetLocation,
          });
        }
      }
    }
  }

  const selectorKeys = [
    ...new Set([...sourceScope.selectors.keys(), ...targetScope.selectors.keys()]),
  ].sort(cmp);
  for (const key of selectorKeys) {
    const sourceList = sourceScope.selectors.get(key);
    const targetList = targetScope.selectors.get(key);
    const nextSelectorPath = [...selectorPath, key];
    if (
      sourceScope.ambiguousSelectors.has(key) ||
      targetScope.ambiguousSelectors.has(key) ||
      !sourceList ||
      !targetList
    ) {
      append({
        code: 'ambiguous-branch',
        messageId,
        selectorPath: nextSelectorPath,
        sourceLocation,
        targetLocation,
      });
      continue;
    }
    const sourceBranches = new Map(sourceList[0]!.node.branches.map((b) => [b.selector, b]));
    const targetBranches = new Map(targetList[0]!.node.branches.map((b) => [b.selector, b]));
    const branchSelectors = [...new Set([...sourceBranches.keys(), ...targetBranches.keys()])].sort(
      cmp,
    );
    for (const branchSelector of branchSelectors) {
      const srcBranch = sourceBranches.get(branchSelector);
      const tgtBranch = targetBranches.get(branchSelector);
      if (!srcBranch || !tgtBranch) {
        append({
          code: 'unmatched-branch',
          messageId,
          selectorPath: nextSelectorPath,
          branchSelector,
          sourceLocation,
          targetLocation,
        });
        continue;
      }
      compareScopes(
        messageId,
        srcBranch.children,
        tgtBranch.children,
        [...selectorPath, `${key}=${branchSelector}`],
        sourceList[0]!.tagPath,
        targetList[0]!.tagPath,
        sourceLocation,
        targetLocation,
        append,
      );
    }
  }
}

/**
 * Compares caller-parsed ICU argument occurrences by message, matched selector
 * branch, and enclosing rich text tag path. Returns deterministic `static_tool`
 * observations containing only identifiers and coordinates.
 */
export function compareIcuRichTextArgumentScope(
  input: IcuRichTextArgumentScopeInput,
): IcuRichTextArgumentScopeResult {
  if (!plain(input)) throw new Error('invalid input');
  assertAllowedKeys(input, INPUT_KEYS);
  const seen = new Set<object>([input]);
  const source = validateInventory(input.source, seen);
  const target = validateInventory(input.target, seen);

  const diagnostics: IcuRichTextArgumentScopeDiagnostic[] = [];
  const append = (diagnostic: IcuRichTextArgumentScopeDiagnostic): void => {
    if (diagnostics.length >= ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };

  const messageIds = [...new Set([...source.keys(), ...target.keys()])].sort(cmp);
  for (const messageId of messageIds) {
    const a = source.get(messageId);
    const b = target.get(messageId);
    if (!a) {
      append({
        code: 'missing-source-message',
        messageId,
        targetLocation: b!.location,
      });
      continue;
    }
    if (!b) {
      append({
        code: 'missing-message',
        messageId,
        sourceLocation: a.location,
      });
      continue;
    }
    if (a.status !== 'parsed' || b.status !== 'parsed') {
      append({
        code:
          a.status === 'unavailable' || b.status === 'unavailable'
            ? 'syntax-unavailable'
            : 'unsupported-syntax',
        messageId,
        sourceLocation: a.location,
        targetLocation: b.location,
      });
      continue;
    }
    compareScopes(messageId, a.nodes!, b.nodes!, [], [], [], a.location, b.location, append);
  }

  diagnostics.sort(
    (a, b) =>
      cmp(a.messageId, b.messageId) ||
      cmp(a.selectorPath?.join('\u0000') ?? '', b.selectorPath?.join('\u0000') ?? '') ||
      cmp(a.tagPath?.join('\u0000') ?? '', b.tagPath?.join('\u0000') ?? '') ||
      cmp(a.branchSelector ?? '', b.branchSelector ?? '') ||
      cmp(a.argumentName ?? '', b.argumentName ?? '') ||
      cmp(a.code, b.code),
  );

  const inconclusive = diagnostics.some((d) => INCONCLUSIVE_CODES.has(d.code));
  return {
    validatorVersion: ICU_RICH_TEXT_ARGUMENT_SCOPE_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
