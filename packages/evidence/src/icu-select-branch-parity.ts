/** Offline parity checks for ordinary ICU select branches in parsed FormatJS messages. */

import {
  findUnsupportedFormatJsMessages,
  FORMATJS_PARITY_LIMITS,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_SELECT_BRANCH_PARITY_VERSION = '1.0.0';
export const ICU_SELECT_BRANCH_PARITY_LIMITS = FORMATJS_PARITY_LIMITS;

export interface IcuSelectBranchParityInput {
  readonly targetLocale: string;
  readonly source: readonly FormatJsMessageObservation[];
  readonly target: readonly FormatJsMessageObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type IcuSelectBranchDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'ambiguous-select'
  | 'missing-select'
  | 'added-select'
  | 'missing-other-branch'
  | 'missing-select-branch'
  | 'added-select-branch'
  | 'missing-branch-argument'
  | 'added-branch-argument';

export interface IcuSelectBranchDiagnostic {
  readonly code: IcuSelectBranchDiagnosticCode;
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly selectorPath?: readonly string[];
  readonly selector?: string;
  readonly argument?: string;
  readonly reason?: string;
  readonly side?: 'source' | 'target';
}

export interface IcuSelectBranchParityResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuSelectBranchDiagnostic[];
}

type Arg = NonNullable<FormatJsMessageObservation['arguments']>[number];
type Branch = NonNullable<Arg['branches']>[number];
interface SelectNode {
  readonly arg: Arg;
  readonly path: readonly string[];
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function key(path: readonly string[]): string {
  return JSON.stringify(path);
}

function validateInventory(
  items: readonly FormatJsMessageObservation[],
): Map<string, FormatJsMessageObservation> {
  if (!Array.isArray(items) || items.length > FORMATJS_PARITY_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  const map = new Map<string, FormatJsMessageObservation>();
  let nodes = 0;
  const seen = new Set<object>();
  const visit = (args: readonly Arg[], depth: number): void => {
    if (
      !Array.isArray(args) ||
      args.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode ||
      depth > FORMATJS_PARITY_LIMITS.maxNestingDepth
    )
      throw new Error('resource limit');
    for (const arg of args) {
      if (
        ++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory ||
        !arg ||
        typeof arg !== 'object' ||
        seen.has(arg)
      )
        throw new Error('invalid input');
      seen.add(arg);
      if (
        typeof arg.name !== 'string' ||
        arg.name.length > FORMATJS_PARITY_LIMITS.maxArgumentNameLength ||
        typeof arg.kind !== 'string'
      )
        throw new Error('invalid input');
      if (arg.branches !== undefined) {
        if (
          !Array.isArray(arg.branches) ||
          arg.branches.length > FORMATJS_PARITY_LIMITS.maxBranchesPerArgument
        )
          throw new Error('resource limit');
        for (const branch of arg.branches) {
          if (!branch || typeof branch !== 'object' || seen.has(branch))
            throw new Error('invalid input');
          seen.add(branch);
          if (
            typeof branch.selector !== 'string' ||
            branch.selector.length > FORMATJS_PARITY_LIMITS.maxSelectorLength
          )
            throw new Error('invalid input');
          visit(branch.arguments, depth + 1);
        }
      }
    }
  };
  for (const item of items) {
    if (!item || typeof item !== 'object' || seen.has(item)) throw new Error('invalid input');
    seen.add(item);
    if (typeof item.id !== 'string' || map.has(item.id)) throw new Error('invalid input');
    if (item.status === 'parsed') visit(item.arguments ?? [], 0);
    map.set(item.id, item);
  }
  return map;
}

function collectSelects(args: readonly Arg[], prefix: readonly string[], out: SelectNode[]): void {
  for (const arg of args) {
    const path = [...prefix, arg.name];
    if (arg.kind === 'select') {
      out.push({ arg, path });
      for (const branch of arg.branches ?? [])
        collectSelects(branch.arguments, [...path, branch.selector], out);
    } else if (arg.kind === 'plural' || arg.kind === 'selectordinal') {
      for (const branch of arg.branches ?? [])
        collectSelects(branch.arguments, [...path, branch.selector], out);
    }
  }
}

function collectPairedSelects(
  source: readonly Arg[],
  target: readonly Arg[],
  prefix: readonly string[],
  sourceOut: SelectNode[],
  targetOut: SelectNode[],
): void {
  const groupByName = (args: readonly Arg[]): Map<string, Arg[]> => {
    const grouped = new Map<string, Arg[]>();
    for (const arg of args) grouped.set(arg.name, [...(grouped.get(arg.name) ?? []), arg]);
    return grouped;
  };
  const sourceByName = groupByName(source);
  const targetByName = groupByName(target);
  for (const [name, sourceArgs] of sourceByName) {
    const targetArgs = targetByName.get(name) ?? [];
    if (sourceArgs.length > 1 || targetArgs.length > 1) {
      for (const arg of sourceArgs) collectSelects([arg], prefix, sourceOut);
      for (const arg of targetArgs) collectSelects([arg], prefix, targetOut);
      continue;
    }
    const sourceArg = sourceArgs[0]!;
    const targetArg = targetArgs[0];
    if (!targetArg) {
      collectSelects([sourceArg], prefix, sourceOut);
      continue;
    }
    if (targetArg.kind !== sourceArg.kind) {
      collectSelects([sourceArg], prefix, sourceOut);
      collectSelects([targetArg], prefix, targetOut);
      continue;
    }
    const path = [...prefix, sourceArg.name];
    if (sourceArg.kind === 'select' && targetArg.kind === 'select') {
      sourceOut.push({ arg: sourceArg, path });
      targetOut.push({ arg: targetArg, path });
      const targetBranches = new Map((targetArg.branches ?? []).map((b) => [b.selector, b]));
      const sourceBranches = new Map((sourceArg.branches ?? []).map((b) => [b.selector, b]));
      for (const branch of sourceArg.branches ?? []) {
        const paired = targetBranches.get(branch.selector);
        if (paired) {
          collectPairedSelects(
            branch.arguments,
            paired.arguments,
            [...path, branch.selector],
            sourceOut,
            targetOut,
          );
        } else collectSelects(branch.arguments, [...path, branch.selector], sourceOut);
      }
      for (const branch of targetArg.branches ?? [])
        if (!sourceBranches.has(branch.selector))
          collectSelects(branch.arguments, [...path, branch.selector], targetOut);
    } else if (
      (sourceArg.kind === 'plural' || sourceArg.kind === 'selectordinal') &&
      (targetArg.kind === 'plural' || targetArg.kind === 'selectordinal')
    ) {
      const targetBranches = new Map((targetArg.branches ?? []).map((b) => [b.selector, b]));
      for (const branch of sourceArg.branches ?? []) {
        const paired = targetBranches.get(branch.selector);
        if (paired)
          collectPairedSelects(
            branch.arguments,
            paired.arguments,
            [...path, branch.selector],
            sourceOut,
            targetOut,
          );
      }
    } else {
      collectSelects([sourceArg], prefix, sourceOut);
      collectSelects([targetArg], prefix, targetOut);
    }
  }
  for (const [name, targetArgs] of targetByName)
    if (!sourceByName.has(name))
      for (const targetArg of targetArgs) collectSelects([targetArg], prefix, targetOut);
}

function directNames(branch: Branch): Set<string> {
  return new Set(branch.arguments.map((arg) => arg.name));
}

export function compareIcuSelectBranchParity(
  input: IcuSelectBranchParityInput,
): IcuSelectBranchParityResult {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean'
  )
    throw new Error('invalid input');
  if (
    typeof input.targetLocale !== 'string' ||
    input.targetLocale.length > FORMATJS_PARITY_LIMITS.maxLocaleLength ||
    !input.targetLocale.trim()
  )
    throw new Error('invalid input');
  if (
    !Array.isArray(input.requiredMessageIds) ||
    input.requiredMessageIds.length > FORMATJS_PARITY_LIMITS.maxRequiredMessageIds
  )
    throw new Error('resource limit');
  const unsupportedMessages = findUnsupportedFormatJsMessages(input);
  const source = validateInventory(input.source);
  const target = validateInventory(input.target);
  const diagnostics: IcuSelectBranchDiagnostic[] = [];
  let inconclusive = false;
  const add = (d: IcuSelectBranchDiagnostic): void => {
    if (diagnostics.length >= FORMATJS_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(d);
  };

  for (const id of [...new Set(input.requiredMessageIds)].sort(cmp)) {
    if (typeof id !== 'string' || id.length > FORMATJS_PARITY_LIMITS.maxMessageIdLength)
      throw new Error('invalid input');
    const s = source.get(id);
    const t = target.get(id);
    if (!s) {
      inconclusive ||= !input.sourceComplete;
      add({
        code: input.sourceComplete ? 'missing-source-message' : 'unknown-message',
        messageId: id,
        ...(t ? { targetLocation: t.location } : {}),
      });
      continue;
    }
    if (!t) {
      inconclusive ||= !input.targetComplete;
      add({
        code: input.targetComplete ? 'missing-message' : 'unknown-message',
        messageId: id,
        sourceLocation: s.location,
      });
      continue;
    }
    if (s.status !== 'parsed' || t.status !== 'parsed') {
      inconclusive = true;
      const unavailable = s.status === 'unavailable' || t.status === 'unavailable';
      add({
        code: unavailable ? 'syntax-unavailable' : 'unsupported-syntax',
        messageId: id,
        sourceLocation: s.location,
        targetLocation: t.location,
        ...((s.reason ?? t.reason) !== undefined ? { reason: s.reason ?? t.reason } : {}),
      });
      continue;
    }
    if (unsupportedMessages.has(id)) {
      inconclusive = true;
      const reason = unsupportedMessages.get(id);
      add({
        code: 'unsupported-syntax',
        messageId: id,
        sourceLocation: s.location,
        targetLocation: t.location,
        ...(reason !== undefined ? { reason } : {}),
      });
      continue;
    }
    const ss: SelectNode[] = [];
    const ts: SelectNode[] = [];
    collectPairedSelects(s.arguments ?? [], t.arguments ?? [], [], ss, ts);
    const group = (nodes: SelectNode[]) => {
      const m = new Map<string, SelectNode[]>();
      for (const node of nodes) {
        const k = key(node.path);
        m.set(k, [...(m.get(k) ?? []), node]);
      }
      return m;
    };
    const sm = group(ss);
    const tm = group(ts);
    const paths = [...new Set([...sm.keys(), ...tm.keys()])].sort(cmp);
    for (const pathKey of paths) {
      const left = sm.get(pathKey) ?? [];
      const right = tm.get(pathKey) ?? [];
      const path = (left[0] ?? right[0])!.path;
      if (left.length > 1 || right.length > 1) {
        inconclusive = true;
        add({
          code: 'ambiguous-select',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          selectorPath: path,
        });
        continue;
      }
      const a = left[0]?.arg;
      const b = right[0]?.arg;
      const ab = a?.branches;
      const bb = b?.branches;
      if (!a || !b) {
        add({
          code: a ? 'missing-select' : 'added-select',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          selectorPath: path,
        });
        continue;
      }
      if (!ab || !bb) {
        inconclusive = true;
        add({
          code: 'unsupported-syntax',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          selectorPath: path,
          reason: 'missing-select-branches',
        });
        continue;
      }
      const labelsA = new Map<string, Branch[]>();
      const labelsB = new Map<string, Branch[]>();
      for (const branch of ab)
        labelsA.set(branch.selector, [...(labelsA.get(branch.selector) ?? []), branch]);
      for (const branch of bb)
        labelsB.set(branch.selector, [...(labelsB.get(branch.selector) ?? []), branch]);
      if (ab.filter((x) => x.selector === 'other').length === 0)
        add({
          code: 'missing-other-branch',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          selectorPath: path,
          side: 'source',
        });
      if (bb.filter((x) => x.selector === 'other').length === 0)
        add({
          code: 'missing-other-branch',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          selectorPath: path,
          side: 'target',
        });
      for (const label of [...new Set([...labelsA.keys(), ...labelsB.keys()])].sort(cmp)) {
        const aa = labelsA.get(label) ?? [];
        const tb = labelsB.get(label) ?? [];
        if (aa.length > 1 || tb.length > 1) {
          inconclusive = true;
          add({
            code: 'ambiguous-select',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            selectorPath: path,
            selector: label,
          });
          continue;
        }
        if (!aa.length) {
          add({
            code: 'added-select-branch',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            selectorPath: path,
            selector: label,
          });
          continue;
        }
        if (!tb.length) {
          add({
            code: 'missing-select-branch',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            selectorPath: path,
            selector: label,
          });
          continue;
        }
        const an = directNames(aa[0]!);
        const bn = directNames(tb[0]!);
        for (const name of [...an].filter((x) => !bn.has(x)).sort(cmp))
          add({
            code: 'missing-branch-argument',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            selectorPath: [...path, label],
            selector: label,
            argument: name,
          });
        for (const name of [...bn].filter((x) => !an.has(x)).sort(cmp))
          add({
            code: 'added-branch-argument',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            selectorPath: [...path, label],
            selector: label,
            argument: name,
          });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.messageId, b.messageId) ||
      cmp(JSON.stringify(a.selectorPath ?? []), JSON.stringify(b.selectorPath ?? [])) ||
      cmp(a.code, b.code) ||
      cmp(a.selector ?? '', b.selector ?? '') ||
      cmp(a.argument ?? '', b.argument ?? ''),
  );
  return {
    targetLocale: input.targetLocale,
    validatorVersion: ICU_SELECT_BRANCH_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
