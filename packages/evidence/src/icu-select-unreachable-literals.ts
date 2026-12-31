/** Offline checks for ordinary ICU select literals against caller-supplied finite domains. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_SELECT_UNREACHABLE_LITERALS_VERSION = '1.0.0';

export interface IcuSelectLiteralDomain {
  readonly messageId: string;
  readonly argument: string;
  readonly closed: boolean;
  readonly values: readonly string[];
}

export interface IcuSelectUnreachableLiteralsInput {
  readonly targetLocale: string;
  readonly source: readonly FormatJsMessageObservation[];
  readonly target: readonly FormatJsMessageObservation[];
  readonly domains: readonly IcuSelectLiteralDomain[];
}

export type IcuSelectUnreachableLiteralCode =
  | 'unreachable-select-branch'
  | 'literal-falls-through-to-other'
  | 'unavailable-domain'
  | 'ambiguous-select';

export interface IcuSelectUnreachableLiteralDiagnostic {
  readonly code: IcuSelectUnreachableLiteralCode;
  readonly messageId: string;
  readonly selectorPath: readonly string[];
  readonly argument?: string;
  readonly selector?: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly reason?: string;
}

export interface IcuSelectUnreachableLiteralsResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuSelectUnreachableLiteralDiagnostic[];
}

type Arg = NonNullable<FormatJsMessageObservation['arguments']>[number];
type Branch = NonNullable<Arg['branches']>[number];
interface SelectNode {
  readonly arg: Arg;
  readonly path: readonly string[];
}
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pathKey = (path: readonly string[]): string => JSON.stringify(path);

function inventory(
  items: readonly FormatJsMessageObservation[],
): Map<string, FormatJsMessageObservation> {
  if (!Array.isArray(items) || items.length > FORMATJS_PARITY_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  const result = new Map<string, FormatJsMessageObservation>();
  const seen = new Set<object>();
  let nodes = 0;
  const visit = (args: readonly Arg[], depth: number): void => {
    if (
      !Array.isArray(args) ||
      args.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode ||
      depth > FORMATJS_PARITY_LIMITS.maxNestingDepth
    )
      throw new Error('resource limit');
    for (const arg of args) {
      if (
        !arg ||
        typeof arg !== 'object' ||
        seen.has(arg) ||
        ++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory
      )
        throw new Error('invalid input');
      seen.add(arg);
      if (
        typeof arg.name !== 'string' ||
        !arg.name ||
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
          if (
            !branch ||
            typeof branch !== 'object' ||
            seen.has(branch) ||
            typeof branch.selector !== 'string' ||
            branch.selector.length > FORMATJS_PARITY_LIMITS.maxSelectorLength
          )
            throw new Error('invalid input');
          seen.add(branch);
          visit(branch.arguments, depth + 1);
        }
      }
    }
  };
  for (const item of items) {
    if (
      !item ||
      typeof item !== 'object' ||
      seen.has(item) ||
      typeof item.id !== 'string' ||
      item.id.length > FORMATJS_PARITY_LIMITS.maxMessageIdLength ||
      result.has(item.id)
    )
      throw new Error('invalid input');
    seen.add(item);
    if (item.status === 'parsed') visit(item.arguments ?? [], 0);
    else if (item.status !== 'unavailable' && item.status !== 'unsupported')
      throw new Error('invalid input');
    result.set(item.id, item);
  }
  return result;
}

function collect(args: readonly Arg[], prefix: readonly string[], out: SelectNode[]): void {
  for (const arg of args) {
    const path = [...prefix, arg.name];
    if (arg.kind === 'select') out.push({ arg, path });
    for (const branch of arg.branches ?? [])
      collect(branch.arguments, [...path, branch.selector], out);
  }
}

function validateDomains(
  domains: readonly IcuSelectLiteralDomain[],
): Map<string, IcuSelectLiteralDomain[]> {
  if (!Array.isArray(domains) || domains.length > FORMATJS_PARITY_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const result = new Map<string, IcuSelectLiteralDomain[]>();
  let characters = 0;
  for (const domain of domains) {
    if (
      !domain ||
      typeof domain !== 'object' ||
      typeof domain.messageId !== 'string' ||
      !domain.messageId ||
      domain.messageId.length > FORMATJS_PARITY_LIMITS.maxMessageIdLength ||
      typeof domain.argument !== 'string' ||
      !domain.argument ||
      domain.argument.length > FORMATJS_PARITY_LIMITS.maxArgumentNameLength ||
      typeof domain.closed !== 'boolean' ||
      !Array.isArray(domain.values) ||
      domain.values.length > FORMATJS_PARITY_LIMITS.maxBranchesPerArgument
    )
      throw new Error('invalid input');
    const seen = new Set<string>();
    for (const value of domain.values) {
      if (
        typeof value !== 'string' ||
        value.length > FORMATJS_PARITY_LIMITS.maxSelectorLength ||
        seen.has(value)
      )
        throw new Error('invalid input');
      seen.add(value);
      characters += value.length;
    }
    if (characters > FORMATJS_PARITY_LIMITS.maxTotalCharacters) throw new Error('resource limit');
    const key = JSON.stringify([domain.messageId, domain.argument]);
    result.set(key, [...(result.get(key) ?? []), domain]);
  }
  return result;
}

export function compareIcuSelectUnreachableLiterals(
  input: IcuSelectUnreachableLiteralsInput,
): IcuSelectUnreachableLiteralsResult {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.targetLocale !== 'string' ||
    !input.targetLocale.trim() ||
    input.targetLocale.length > FORMATJS_PARITY_LIMITS.maxLocaleLength
  )
    throw new Error('invalid input');
  const source = inventory(input.source);
  const target = inventory(input.target);
  const domains = validateDomains(input.domains);
  const diagnostics: IcuSelectUnreachableLiteralDiagnostic[] = [];
  let inconclusive = false;
  const add = (diagnostic: IcuSelectUnreachableLiteralDiagnostic): void => {
    if (diagnostics.length >= FORMATJS_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  for (const id of [...new Set([...source.keys(), ...target.keys()])].sort(cmp)) {
    const s = source.get(id);
    const t = target.get(id);
    if (!s || !t || s.status !== 'parsed' || t.status !== 'parsed') {
      inconclusive = true;
      continue;
    }
    const ss: SelectNode[] = [];
    const ts: SelectNode[] = [];
    collect(s.arguments ?? [], [], ss);
    collect(t.arguments ?? [], [], ts);
    const sm = new Map<string, SelectNode[]>();
    const tm = new Map<string, SelectNode[]>();
    for (const node of ss)
      sm.set(pathKey(node.path), [...(sm.get(pathKey(node.path)) ?? []), node]);
    for (const node of ts)
      tm.set(pathKey(node.path), [...(tm.get(pathKey(node.path)) ?? []), node]);
    for (const key of [...new Set([...sm.keys(), ...tm.keys()])].sort(cmp)) {
      const left = sm.get(key) ?? [];
      const right = tm.get(key) ?? [];
      const node = right[0] ?? left[0]!;
      if (left.length > 1 || right.length > 1) {
        inconclusive = true;
        add({
          code: 'ambiguous-select',
          messageId: id,
          selectorPath: node.path,
          sourceLocation: s.location,
          targetLocation: t.location,
        });
        continue;
      }
      const mapped = domains.get(JSON.stringify([id, node.arg.name])) ?? [];
      if (mapped.length !== 1 || !mapped[0]!.closed) {
        inconclusive = true;
        add({
          code: 'unavailable-domain',
          messageId: id,
          selectorPath: node.path,
          argument: node.arg.name,
          sourceLocation: s.location,
          targetLocation: t.location,
          reason:
            mapped.length > 1
              ? 'ambiguous-domain'
              : mapped.length === 0
                ? 'missing-domain'
                : 'open-domain',
        });
        continue;
      }
      const domain = new Set(mapped[0]!.values);
      const sourceBranches = new Map<string, Branch[]>();
      const targetBranches = new Map<string, Branch[]>();
      for (const branch of left[0]?.arg.branches ?? [])
        sourceBranches.set(branch.selector, [
          ...(sourceBranches.get(branch.selector) ?? []),
          branch,
        ]);
      for (const branch of right[0]?.arg.branches ?? [])
        targetBranches.set(branch.selector, [
          ...(targetBranches.get(branch.selector) ?? []),
          branch,
        ]);
      if (
        [...sourceBranches.values(), ...targetBranches.values()].some(
          (branches) => branches.length > 1,
        )
      ) {
        inconclusive = true;
        add({
          code: 'ambiguous-select',
          messageId: id,
          selectorPath: node.path,
          argument: node.arg.name,
          sourceLocation: s.location,
          targetLocation: t.location,
        });
        continue;
      }
      for (const selector of [...targetBranches.keys()].sort(cmp))
        if (selector !== 'other' && !domain.has(selector))
          add({
            code: 'unreachable-select-branch',
            messageId: id,
            selectorPath: node.path,
            argument: node.arg.name,
            selector,
            sourceLocation: s.location,
            targetLocation: t.location,
          });
      if (left.length && targetBranches.has('other'))
        for (const selector of [...domain].sort(cmp))
          if (sourceBranches.has(selector) && !targetBranches.has(selector))
            add({
              code: 'literal-falls-through-to-other',
              messageId: id,
              selectorPath: node.path,
              argument: node.arg.name,
              selector,
              sourceLocation: s.location,
              targetLocation: t.location,
            });
    }
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.messageId, b.messageId) ||
      cmp(pathKey(a.selectorPath), pathKey(b.selectorPath)) ||
      cmp(a.code, b.code) ||
      cmp(a.selector ?? '', b.selector ?? '') ||
      cmp(a.argument ?? '', b.argument ?? ''),
  );
  return {
    targetLocale: input.targetLocale,
    validatorVersion: ICU_SELECT_UNREACHABLE_LITERALS_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
