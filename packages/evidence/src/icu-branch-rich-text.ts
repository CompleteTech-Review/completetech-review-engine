/** Offline parity checks for rich text occurrences inside corresponding ICU branches. */

import {
  compareIcuRichTextParity,
  ICU_RICH_TEXT_PARITY_LIMITS,
  type IcuRichTextObservation,
  type IcuRichTextParityInput,
  type IcuRichTextLocation,
  type IcuRichTextTag,
} from './icu-rich-text-parity.js';

export const ICU_BRANCH_RICH_TEXT_VERSION = '1.0.0';

export type IcuBranchRichTextInput = IcuRichTextParityInput;

export type IcuBranchRichTextDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'missing-tag'
  | 'extra-tag';

export interface IcuBranchRichTextDiagnostic {
  readonly code: IcuBranchRichTextDiagnosticCode;
  readonly messageId: string;
  readonly tagId?: string;
  /** Selector keys from the outermost selector to the branch being compared. */
  readonly selectorPath?: readonly string[];
  readonly tagPath?: readonly string[];
  readonly sourceLocation?: IcuRichTextLocation;
  readonly targetLocation?: IcuRichTextLocation;
}

export interface IcuBranchRichTextResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuBranchRichTextDiagnostic[];
}

type BranchInventory = Map<string, { tags: Map<string, number>; path: readonly string[] }>;

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function collect(
  tags: readonly IcuRichTextTag[],
  parentPath: readonly string[],
  out: BranchInventory,
): void {
  const addTags = (list: readonly IcuRichTextTag[], counts: Map<string, number>): void => {
    for (const tag of list) {
      counts.set(tag.id, (counts.get(tag.id) ?? 0) + 1);
      addTags(tag.children ?? [], counts);
    }
  };
  for (const tag of tags) {
    for (const branch of tag.branches ?? []) {
      const path = [...parentPath, tag.id, branch.selector];
      const key = JSON.stringify(path);
      const record = out.get(key) ?? { tags: new Map<string, number>(), path };
      addTags(branch.tags, record.tags);
      out.set(key, record);
      collect(branch.tags, path, out);
    }
    collect(tag.children ?? [], parentPath, out);
  }
}

function inventory(
  observations: readonly IcuRichTextObservation[],
): Map<string, IcuRichTextObservation> {
  return new Map(observations.map((observation) => [observation.messageId, observation]));
}

export function compareIcuBranchRichText(input: IcuBranchRichTextInput): IcuBranchRichTextResult {
  // Delegate input shape, cycle, density, and resource validation to the established helper.
  compareIcuRichTextParity(input);
  const source = inventory(input.source);
  const target = inventory(input.target);
  const diagnostics: IcuBranchRichTextDiagnostic[] = [];
  const append = (diagnostic: IcuBranchRichTextDiagnostic): void => {
    if (diagnostics.length >= ICU_RICH_TEXT_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  for (const messageId of [...new Set(input.requiredMessageIds)].sort(cmp)) {
    const left = source.get(messageId);
    const right = target.get(messageId);
    if (!left) {
      append({
        code: input.sourceComplete ? 'missing-source-message' : 'unknown-message',
        messageId,
        ...(right ? { targetLocation: right.location } : {}),
      });
      continue;
    }
    if (!right) {
      append({
        code: input.targetComplete ? 'missing-message' : 'unknown-message',
        messageId,
        sourceLocation: left.location,
      });
      continue;
    }
    if (left.status !== 'parsed' || right.status !== 'parsed') {
      append({
        code:
          left.status === 'unavailable' || right.status === 'unavailable'
            ? 'syntax-unavailable'
            : 'unsupported-syntax',
        messageId,
        sourceLocation: left.location,
        targetLocation: right.location,
      });
      continue;
    }
    const a: BranchInventory = new Map();
    const b: BranchInventory = new Map();
    collect(left.tags!, [], a);
    collect(right.tags!, [], b);
    for (const key of [...a.keys()].filter((item) => b.has(item)).sort(cmp)) {
      const sourceBranch = a.get(key)!;
      const targetBranch = b.get(key)!;
      const ids = [...new Set([...sourceBranch.tags.keys(), ...targetBranch.tags.keys()])].sort(
        cmp,
      );
      for (const tagId of ids) {
        const sourceCount = sourceBranch.tags.get(tagId) ?? 0;
        const targetCount = targetBranch.tags.get(tagId) ?? 0;
        for (let i = targetCount; i < sourceCount; i++)
          append({
            code: 'missing-tag',
            messageId,
            tagId,
            selectorPath: sourceBranch.path,
            tagPath: [...sourceBranch.path, tagId],
            sourceLocation: left.location,
            targetLocation: right.location,
          });
        for (let i = sourceCount; i < targetCount; i++)
          append({
            code: 'extra-tag',
            messageId,
            tagId,
            selectorPath: sourceBranch.path,
            tagPath: [...sourceBranch.path, tagId],
            sourceLocation: left.location,
            targetLocation: right.location,
          });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.messageId, b.messageId) ||
      cmp(JSON.stringify(a.selectorPath ?? []), JSON.stringify(b.selectorPath ?? [])) ||
      cmp(a.tagId ?? '', b.tagId ?? '') ||
      cmp(a.code, b.code),
  );
  return {
    validatorVersion: ICU_BRANCH_RICH_TEXT_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
