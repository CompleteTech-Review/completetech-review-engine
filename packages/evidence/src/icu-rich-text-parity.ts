/** Offline parity comparison for rich text tags in already parsed ICU observations. */

export const ICU_RICH_TEXT_PARITY_VERSION = '1.0.0';

export const ICU_RICH_TEXT_PARITY_LIMITS = {
  maxMessagesPerInventory: 5000,
  maxRequiredMessageIds: 5000,
  maxMessageIdLength: 1024,
  maxTagIdLength: 256,
  maxFilePathLength: 1024,
  maxTagsPerList: 1000,
  maxBranchesPerTag: 64,
  maxNestingDepth: 16,
  maxNodesPerInventory: 50000,
  maxTotalCharacters: 1000000,
  maxDiagnostics: 20000,
} as const;

export interface IcuRichTextLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface IcuRichTextBranch {
  readonly selector: string;
  readonly tags: readonly IcuRichTextTag[];
}

export interface IcuRichTextTag {
  readonly id: string;
  readonly children?: readonly IcuRichTextTag[];
  /** Branches are used for already parsed plural/select constructs. */
  readonly branches?: readonly IcuRichTextBranch[];
}

export type IcuRichTextObservationStatus = 'parsed' | 'unavailable' | 'unsupported';

export interface IcuRichTextObservation {
  readonly messageId: string;
  readonly location: IcuRichTextLocation;
  readonly status: IcuRichTextObservationStatus;
  /** Required (including []) when status is parsed. */
  readonly tags?: readonly IcuRichTextTag[];
}

export interface IcuRichTextParityInput {
  readonly source: readonly IcuRichTextObservation[];
  readonly target: readonly IcuRichTextObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type IcuRichTextDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'missing-tag'
  | 'extra-tag';

export interface IcuRichTextDiagnostic {
  readonly code: IcuRichTextDiagnosticCode;
  readonly messageId: string;
  readonly tagId?: string;
  readonly tagPath?: readonly string[];
  readonly sourceLocation?: IcuRichTextLocation;
  readonly targetLocation?: IcuRichTextLocation;
}

export interface IcuRichTextParityResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuRichTextDiagnostic[];
}

interface NormalizedObservation {
  readonly status: IcuRichTextObservationStatus;
  readonly location: IcuRichTextLocation;
  readonly tags?: readonly IcuRichTextTag[];
}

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

function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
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
  const file = str(raw.file, ICU_RICH_TEXT_PARITY_LIMITS.maxFilePathLength);
  if (typeof raw.line !== 'number' || !Number.isSafeInteger(raw.line) || raw.line < 1)
    throw new Error('invalid input');
  if (
    raw.column !== undefined &&
    (typeof raw.column !== 'number' || !Number.isSafeInteger(raw.column) || raw.column < 1)
  )
    throw new Error('invalid input');
  return raw.column === undefined
    ? { file, line: raw.line }
    : { file, line: raw.line, column: raw.column as number };
}

function validateInventory(raw: unknown, seen: Set<object>): Map<string, NormalizedObservation> {
  dense(raw);
  if (raw.length > ICU_RICH_TEXT_PARITY_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  let nodes = 0;
  let chars = 0;
  const count = (value: string): void => {
    chars += value.length;
    if (chars > ICU_RICH_TEXT_PARITY_LIMITS.maxTotalCharacters) throw new Error('resource limit');
  };
  const result = new Map<string, NormalizedObservation>();
  for (const item of raw) {
    if (!plain(item) || seen.has(item)) throw new Error('invalid input');
    seen.add(item);
    if (++nodes > ICU_RICH_TEXT_PARITY_LIMITS.maxNodesPerInventory)
      throw new Error('resource limit');
    const messageId = str(item.messageId, ICU_RICH_TEXT_PARITY_LIMITS.maxMessageIdLength, true);
    count(messageId);
    if (result.has(messageId)) throw new Error('duplicate message id');
    const location = validateLocation(item.location, seen);
    count(location.file);
    const status = item.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported')
      throw new Error('invalid input');
    let tags: readonly IcuRichTextTag[] | undefined;
    if (status === 'parsed') {
      const walk = (list: unknown, depth: number): IcuRichTextTag[] => {
        dense(list);
        if (
          depth > ICU_RICH_TEXT_PARITY_LIMITS.maxNestingDepth ||
          list.length > ICU_RICH_TEXT_PARITY_LIMITS.maxTagsPerList
        )
          throw new Error('resource limit');
        const out: IcuRichTextTag[] = [];
        for (const entry of list) {
          if (!plain(entry) || seen.has(entry)) throw new Error('invalid input');
          seen.add(entry);
          if (++nodes > ICU_RICH_TEXT_PARITY_LIMITS.maxNodesPerInventory)
            throw new Error('resource limit');
          const id = str(entry.id, ICU_RICH_TEXT_PARITY_LIMITS.maxTagIdLength);
          count(id);
          let children: IcuRichTextTag[] | undefined;
          if (entry.children !== undefined) children = walk(entry.children, depth + 1);
          let branches: IcuRichTextBranch[] | undefined;
          if (entry.branches !== undefined) {
            dense(entry.branches);
            if (entry.branches.length > ICU_RICH_TEXT_PARITY_LIMITS.maxBranchesPerTag)
              throw new Error('resource limit');
            branches = [];
            const selectors = new Set<string>();
            for (const branch of entry.branches) {
              if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);
              const selector = str(
                branch.selector,
                ICU_RICH_TEXT_PARITY_LIMITS.maxTagIdLength,
                true,
              );
              count(selector);
              if (selectors.has(selector)) throw new Error('invalid input');
              selectors.add(selector);
              branches.push({ selector, tags: walk(branch.tags, depth + 1) });
            }
          }
          out.push({
            id,
            ...(children !== undefined ? { children } : {}),
            ...(branches !== undefined ? { branches } : {}),
          });
        }
        return out;
      };
      tags = walk(item.tags, 0);
    } else if (item.tags !== undefined) throw new Error('invalid input');
    result.set(messageId, { status, location, ...(tags !== undefined ? { tags } : {}) });
  }
  return result;
}

function compareLists(
  messageId: string,
  source: readonly IcuRichTextTag[],
  target: readonly IcuRichTextTag[],
  sourceLocation: IcuRichTextLocation,
  targetLocation: IcuRichTextLocation,
  parentPath: readonly string[],
  append: (d: IcuRichTextDiagnostic) => void,
): void {
  const canonicalTag = (tag: IcuRichTextTag): string =>
    JSON.stringify([
      tag.id,
      (tag.children ?? []).map(canonicalTag).sort(cmp),
      (tag.branches ?? [])
        .map((branch) => [branch.selector, branch.tags.map(canonicalTag).sort(cmp)] as const)
        .sort(([a], [b]) => cmp(a, b)),
    ]);
  const group = (tags: readonly IcuRichTextTag[]) => {
    const map = new Map<string, IcuRichTextTag[]>();
    for (const tag of tags) map.set(tag.id, [...(map.get(tag.id) ?? []), tag]);
    for (const values of map.values()) values.sort((a, b) => cmp(canonicalTag(a), canonicalTag(b)));
    return map;
  };
  const left = group(source);
  const right = group(target);
  const ids = [...new Set([...left.keys(), ...right.keys()])].sort(cmp);
  for (const id of ids) {
    const sourceGroup = left.get(id) ?? [];
    const targetGroup = right.get(id) ?? [];
    const targetCounts = new Map<string, number>();
    for (const tag of targetGroup) {
      const key = canonicalTag(tag);
      targetCounts.set(key, (targetCounts.get(key) ?? 0) + 1);
    }
    const sourceCounts = new Map<string, number>();
    for (const tag of sourceGroup) {
      const key = canonicalTag(tag);
      sourceCounts.set(key, (sourceCounts.get(key) ?? 0) + 1);
    }
    const sharedCounts = new Map<string, number>();
    for (const [key, count] of sourceCounts) {
      const shared = Math.min(count, targetCounts.get(key) ?? 0);
      if (shared > 0) sharedCounts.set(key, shared);
    }
    const unmatched = (tags: readonly IcuRichTextTag[]) => {
      const remaining = new Map(sharedCounts);
      return tags.filter((tag) => {
        const key = canonicalTag(tag);
        const count = remaining.get(key) ?? 0;
        if (count === 0) return true;
        remaining.set(key, count - 1);
        return false;
      });
    };
    const a = unmatched(sourceGroup);
    const b = unmatched(targetGroup);
    const shared = Math.min(a.length, b.length);
    for (let i = shared; i < a.length; i++)
      append({
        code: 'missing-tag',
        messageId,
        tagId: id,
        tagPath: [...parentPath, id],
        sourceLocation,
        targetLocation,
      });
    for (let i = shared; i < b.length; i++)
      append({
        code: 'extra-tag',
        messageId,
        tagId: id,
        tagPath: [...parentPath, id],
        sourceLocation,
        targetLocation,
      });
    for (let i = 0; i < shared; i++) {
      const path = [...parentPath, id];
      compareLists(
        messageId,
        a[i]!.children ?? [],
        b[i]!.children ?? [],
        sourceLocation,
        targetLocation,
        path,
        append,
      );
      const sourceBranches = new Map(
        (a[i]!.branches ?? []).map((branch) => [branch.selector, branch.tags]),
      );
      const targetBranches = new Map(
        (b[i]!.branches ?? []).map((branch) => [branch.selector, branch.tags]),
      );
      for (const selector of [...sourceBranches.keys()]
        .filter((s) => targetBranches.has(s))
        .sort(cmp)) {
        compareLists(
          messageId,
          sourceBranches.get(selector)!,
          targetBranches.get(selector)!,
          sourceLocation,
          targetLocation,
          [...path, selector],
          append,
        );
      }
    }
  }
}

export function compareIcuRichTextParity(input: IcuRichTextParityInput): IcuRichTextParityResult {
  if (
    !plain(input) ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean'
  )
    throw new Error('invalid input');
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_RICH_TEXT_PARITY_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const required = new Set<string>();
  let requiredChars = 0;
  for (const value of input.requiredMessageIds) {
    const id = str(value, ICU_RICH_TEXT_PARITY_LIMITS.maxMessageIdLength, true);
    requiredChars += id.length;
    if (requiredChars > ICU_RICH_TEXT_PARITY_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    required.add(id);
  }
  const seen = new Set<object>([input]);
  const source = validateInventory(input.source, seen);
  const target = validateInventory(input.target, seen);
  const diagnostics: IcuRichTextDiagnostic[] = [];
  const append = (diagnostic: IcuRichTextDiagnostic): void => {
    if (diagnostics.length >= ICU_RICH_TEXT_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  for (const messageId of [...required].sort(cmp)) {
    const a = source.get(messageId);
    const b = target.get(messageId);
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
    compareLists(messageId, a.tags!, b.tags!, a.location, b.location, [], append);
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.messageId, b.messageId) ||
      cmp(a.tagPath?.join('\u0000') ?? '', b.tagPath?.join('\u0000') ?? '') ||
      cmp(a.code, b.code),
  );
  return {
    validatorVersion: ICU_RICH_TEXT_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
