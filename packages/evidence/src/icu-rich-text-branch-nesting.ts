/** Offline checks for caller-disallowed ancestor/descendant rich-text tag pairs. */

import {
  ICU_RICH_TEXT_PARITY_LIMITS,
  type IcuRichTextLocation,
  type IcuRichTextObservation,
  type IcuRichTextTag,
} from './icu-rich-text-parity.js';

export const ICU_RICH_TEXT_BRANCH_NESTING_VERSION = '1.0.0';

export const ICU_RICH_TEXT_BRANCH_NESTING_LIMITS = {
  maxMessagesPerInventory: ICU_RICH_TEXT_PARITY_LIMITS.maxMessagesPerInventory,
  maxMessageIdLength: ICU_RICH_TEXT_PARITY_LIMITS.maxMessageIdLength,
  maxTagIdLength: ICU_RICH_TEXT_PARITY_LIMITS.maxTagIdLength,
  maxFilePathLength: ICU_RICH_TEXT_PARITY_LIMITS.maxFilePathLength,
  maxTagsPerList: ICU_RICH_TEXT_PARITY_LIMITS.maxTagsPerList,
  maxBranchesPerTag: ICU_RICH_TEXT_PARITY_LIMITS.maxBranchesPerTag,
  maxNestingDepth: ICU_RICH_TEXT_PARITY_LIMITS.maxNestingDepth,
  maxNodesPerInventory: ICU_RICH_TEXT_PARITY_LIMITS.maxNodesPerInventory,
  maxTotalCharacters: ICU_RICH_TEXT_PARITY_LIMITS.maxTotalCharacters,
  maxDiagnostics: ICU_RICH_TEXT_PARITY_LIMITS.maxDiagnostics,
} as const;

export interface IcuRichTextDisallowedPair {
  readonly ancestorTagId: string;
  readonly descendantTagId: string;
}

export interface IcuRichTextBranchNestingInput {
  readonly source: readonly IcuRichTextObservation[];
  readonly target: readonly IcuRichTextObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
  readonly disallowedPairs: readonly IcuRichTextDisallowedPair[];
}

export interface IcuRichTextBranchNestingDiagnostic {
  readonly code:
    | 'disallowed-nesting'
    | 'missing-message'
    | 'missing-source-message'
    | 'unknown-message'
    | 'syntax-unavailable'
    | 'unsupported-syntax';
  readonly messageId: string;
  readonly ancestorTagId?: string;
  readonly descendantTagId?: string;
  readonly branchPath?: readonly string[];
  readonly sourceLocation?: IcuRichTextLocation;
  readonly targetLocation?: IcuRichTextLocation;
}

export interface IcuRichTextBranchNestingResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuRichTextBranchNestingDiagnostic[];
}

const plain = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}
function str(value: unknown, max: number, empty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  if (!empty && !value.trim()) throw new Error('invalid input');
  return value;
}

function validate(input: unknown): asserts input is IcuRichTextBranchNestingInput {
  if (
    !plain(input) ||
    Object.keys(input).some(
      (key) =>
        ![
          'source',
          'target',
          'requiredMessageIds',
          'sourceComplete',
          'targetComplete',
          'disallowedPairs',
        ].includes(key),
    )
  )
    throw new Error('invalid input');
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  const seen = new Set<object>([input]);
  let chars = 0;
  const count = (s: string) => {
    chars += s.length;
    if (chars > ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  dense(input.disallowedPairs);
  if (input.disallowedPairs.length > ICU_RICH_TEXT_PARITY_LIMITS.maxDiagnostics)
    throw new Error('resource limit');
  const pairs = new Set<string>();
  for (const raw of input.disallowedPairs) {
    if (
      !plain(raw) ||
      seen.has(raw) ||
      Object.keys(raw).some((key) => !['ancestorTagId', 'descendantTagId'].includes(key))
    )
      throw new Error('invalid input');
    seen.add(raw);
    const a = str(raw.ancestorTagId, ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxTagIdLength);
    const d = str(raw.descendantTagId, ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxTagIdLength);
    count(a);
    count(d);
    const key = JSON.stringify([a, d]);
    if (pairs.has(key)) throw new Error('invalid input');
    pairs.add(key);
  }
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_RICH_TEXT_PARITY_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  for (const id of input.requiredMessageIds) {
    const s = str(id, ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxMessageIdLength, true);
    count(s);
  }
  for (const inventory of [input.source, input.target]) {
    dense(inventory);
    if (inventory.length > ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxMessagesPerInventory)
      throw new Error('resource limit');
    let nodes = 0;
    const walk = (raw: unknown, depth: number): void => {
      dense(raw);
      if (
        depth > ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxNestingDepth ||
        raw.length > ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxTagsPerList
      )
        throw new Error('resource limit');
      for (const item of raw) {
        if (
          !plain(item) ||
          seen.has(item) ||
          Object.keys(item).some((key) => !['id', 'children', 'branches'].includes(key))
        )
          throw new Error('invalid input');
        seen.add(item);
        if (++nodes > ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxNodesPerInventory)
          throw new Error('resource limit');
        count(str(item.id, ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxTagIdLength));
        if (item.children !== undefined) walk(item.children, depth + 1);
        if (item.branches !== undefined) {
          dense(item.branches);
          if (item.branches.length > ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxBranchesPerTag)
            throw new Error('resource limit');
          const selectors = new Set<string>();
          for (const branch of item.branches) {
            if (
              !plain(branch) ||
              seen.has(branch) ||
              Object.keys(branch).some((key) => !['selector', 'tags'].includes(key))
            )
              throw new Error('invalid input');
            seen.add(branch);
            const selector = str(
              branch.selector,
              ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxTagIdLength,
              true,
            );
            count(selector);
            if (selectors.has(selector)) throw new Error('invalid input');
            selectors.add(selector);
            walk(branch.tags, depth + 1);
          }
        }
      }
    };
    const ids = new Set<string>();
    for (const raw of inventory) {
      if (
        !plain(raw) ||
        seen.has(raw) ||
        Object.keys(raw).some((key) => !['messageId', 'location', 'status', 'tags'].includes(key))
      )
        throw new Error('invalid input');
      seen.add(raw);
      const id = str(raw.messageId, ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxMessageIdLength, true);
      count(id);
      if (ids.has(id)) throw new Error('duplicate message id');
      ids.add(id);
      const loc = raw.location;
      if (
        !plain(loc) ||
        seen.has(loc) ||
        Object.keys(loc).some((key) => !['file', 'line', 'column'].includes(key))
      )
        throw new Error('invalid input');
      seen.add(loc);
      count(str(loc.file, ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxFilePathLength));
      if (
        !Number.isSafeInteger(loc.line) ||
        (loc.line as number) < 1 ||
        (loc.column !== undefined &&
          (!Number.isSafeInteger(loc.column) || (loc.column as number) < 1))
      )
        throw new Error('invalid input');
      if (!['parsed', 'unavailable', 'unsupported'].includes(String(raw.status)))
        throw new Error('invalid input');
      if (raw.status === 'parsed') walk(raw.tags, 0);
      else if (raw.tags !== undefined) throw new Error('invalid input');
    }
  }
}

interface Witness {
  readonly messageId: string;
  readonly ancestorTagId: string;
  readonly descendantTagId: string;
  readonly branchPath: readonly string[];
}
function findWitnesses(
  messageId: string,
  tags: readonly IcuRichTextTag[],
  pairs: readonly IcuRichTextDisallowedPair[],
): Witness[] {
  const found: Witness[] = [];
  const visit = (
    list: readonly IcuRichTextTag[],
    ancestors: readonly string[],
    branches: readonly string[],
  ): void => {
    for (const tag of list) {
      for (const pair of pairs)
        if (tag.id === pair.descendantTagId && ancestors.includes(pair.ancestorTagId)) {
          const witness = {
            messageId,
            ancestorTagId: pair.ancestorTagId,
            descendantTagId: tag.id,
            branchPath: branches,
          };
          found.push(witness);
        }
      const chain = [...ancestors, tag.id];
      visit(tag.children ?? [], chain, branches);
      for (const branch of tag.branches ?? [])
        visit(branch.tags, chain, [...branches, tag.id, branch.selector]);
    }
  };
  visit(tags, [], []);
  return found;
}

export function compareIcuRichTextBranchNesting(
  input: IcuRichTextBranchNestingInput,
): IcuRichTextBranchNestingResult {
  validate(input);
  const src = new Map(input.source.map((item) => [item.messageId, item]));
  const dst = new Map(input.target.map((item) => [item.messageId, item]));
  const diagnostics: IcuRichTextBranchNestingDiagnostic[] = [];
  const append = (d: IcuRichTextBranchNestingDiagnostic) => {
    if (diagnostics.length >= ICU_RICH_TEXT_BRANCH_NESTING_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(d);
  };
  for (const messageId of [...new Set(input.requiredMessageIds)].sort(cmp)) {
    const a = src.get(messageId);
    const b = dst.get(messageId);
    if (!a) {
      append({
        code: input.sourceComplete ? 'missing-source-message' : 'unknown-message',
        messageId,
        ...(b ? { targetLocation: b.location } : {}),
      });
      continue;
    }
    if (!b) {
      append({
        code: input.targetComplete ? 'missing-message' : 'unknown-message',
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
    const before = new Map<string, number>();
    for (const witness of findWitnesses(messageId, a.tags!, input.disallowedPairs)) {
      const key = JSON.stringify(witness);
      before.set(key, (before.get(key) ?? 0) + 1);
    }
    for (const witness of findWitnesses(messageId, b.tags!, input.disallowedPairs)) {
      const key = JSON.stringify(witness);
      const prior = before.get(key) ?? 0;
      if (prior > 0) before.set(key, prior - 1);
      else
        append({
          code: 'disallowed-nesting',
          ...witness,
          sourceLocation: a.location,
          targetLocation: b.location,
        });
    }
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.messageId, b.messageId) ||
      cmp(JSON.stringify(a.branchPath ?? []), JSON.stringify(b.branchPath ?? [])) ||
      cmp(a.ancestorTagId ?? '', b.ancestorTagId ?? '') ||
      cmp(a.descendantTagId ?? '', b.descendantTagId ?? '') ||
      cmp(a.code, b.code),
  );
  return {
    validatorVersion: ICU_RICH_TEXT_BRANCH_NESTING_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
