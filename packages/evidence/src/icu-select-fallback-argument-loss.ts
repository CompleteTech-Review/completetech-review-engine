/** Offline comparison of reachable interpolation arguments across ICU select changes. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_SELECT_FALLBACK_ARGUMENT_LOSS_VERSION = '1.0.0';

export const ICU_SELECT_FALLBACK_ARGUMENT_LOSS_LIMITS = {
  maxBranchExplorations: 10_000,
} as const;

export interface IcuSelectFallbackArgumentLossInput {
  readonly targetLocale: string;
  readonly source: readonly FormatJsMessageObservation[];
  readonly target: readonly FormatJsMessageObservation[];
}

export interface IcuSelectFallbackArgumentLossDiagnostic {
  readonly code: 'missing-reachable-argument' | 'added-reachable-argument' | 'incomplete-select';
  readonly messageId: string;
  readonly argument?: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly selectors?: Readonly<Record<string, string>>;
}

export interface IcuSelectFallbackArgumentLossResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuSelectFallbackArgumentLossDiagnostic[];
}

type Arg = NonNullable<FormatJsMessageObservation['arguments']>[number];
type Branch = NonNullable<Arg['branches']>[number];
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function inventory(
  items: readonly FormatJsMessageObservation[],
): Map<string, FormatJsMessageObservation> {
  if (!Array.isArray(items) || items.length > FORMATJS_PARITY_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  const result = new Map<string, FormatJsMessageObservation>();
  let nodes = 0;
  const walk = (args: readonly Arg[], depth: number): void => {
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
        ++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory ||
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
            typeof branch.selector !== 'string' ||
            branch.selector.length > FORMATJS_PARITY_LIMITS.maxSelectorLength
          )
            throw new Error('invalid input');
          walk(branch.arguments, depth + 1);
        }
      }
    }
  };
  for (const item of items) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.id !== 'string' ||
      item.id.length > FORMATJS_PARITY_LIMITS.maxMessageIdLength ||
      result.has(item.id)
    )
      throw new Error('invalid input');
    if (item.status === 'parsed') walk(item.arguments ?? [], 0);
    else if (item.status !== 'unavailable' && item.status !== 'unsupported')
      throw new Error('invalid input');
    result.set(item.id, item);
  }
  return result;
}

function selectors(args: readonly Arg[], keys: Map<string, Set<string>>): void {
  for (const arg of args) {
    if (arg.kind !== 'select') continue;
    const values = keys.get(arg.name) ?? new Set<string>();
    for (const branch of arg.branches ?? []) values.add(branch.selector);
    keys.set(arg.name, values);
    for (const branch of arg.branches ?? []) selectors(branch.arguments, keys);
  }
}

function resolve(
  args: readonly Arg[],
  values: ReadonlyMap<string, string>,
  reached: Set<string>,
): boolean {
  for (const arg of args) {
    reached.add(arg.name);
    if (arg.kind !== 'select') continue;
    if (!arg.branches) return false;
    const bySelector = new Map<string, Branch[]>();
    for (const branch of arg.branches)
      bySelector.set(branch.selector, [...(bySelector.get(branch.selector) ?? []), branch]);
    if ([...bySelector.values()].some((branches) => branches.length !== 1)) return false;
    const selected = values.get(arg.name)!;
    const branch = bySelector.get(selected)?.[0] ?? bySelector.get('other')?.[0];
    if (!branch) return false;
    if (!resolve(branch.arguments, values, reached)) return false;
  }
  return true;
}

export function compareIcuSelectFallbackArgumentLoss(
  input: IcuSelectFallbackArgumentLossInput,
): IcuSelectFallbackArgumentLossResult {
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
  const diagnostics: IcuSelectFallbackArgumentLossDiagnostic[] = [];
  let inconclusive = false;
  let explorations = 0;
  const add = (diagnostic: IcuSelectFallbackArgumentLossDiagnostic): void => {
    if (diagnostics.length >= FORMATJS_PARITY_LIMITS.maxDiagnostics) {
      inconclusive = true;
      return;
    }
    diagnostics.push(diagnostic);
  };
  for (const id of [...new Set([...source.keys(), ...target.keys()])].sort(cmp)) {
    const s = source.get(id);
    const t = target.get(id);
    if (!s || !t || s.status !== 'parsed' || t.status !== 'parsed') {
      inconclusive = true;
      continue;
    }
    const keys = new Map<string, Set<string>>();
    selectors(s.arguments ?? [], keys);
    selectors(t.arguments ?? [], keys);
    const names = [...keys.keys()].sort(cmp);
    const choices = names.map((name) =>
      [...new Set([...keys.get(name)!, `\u0000residual:${name}`])].sort(cmp),
    );
    let overflow = false;
    const assignment = new Map<string, string>();
    const compare = (): void => {
      if (++explorations > ICU_SELECT_FALLBACK_ARGUMENT_LOSS_LIMITS.maxBranchExplorations) {
        overflow = true;
        return;
      }
      const sa = new Set<string>();
      const ta = new Set<string>();
      const sourceComplete = resolve(s.arguments ?? [], assignment, sa);
      const targetComplete = resolve(t.arguments ?? [], assignment, ta);
      if (!sourceComplete || !targetComplete) {
        inconclusive = true;
        add({
          code: 'incomplete-select',
          messageId: id,
          sourceLocation: s.location,
          targetLocation: t.location,
          selectors: Object.fromEntries(assignment),
        });
        return;
      }
      for (const argument of [...sa].filter((name) => !ta.has(name)).sort(cmp))
        add({
          code: 'missing-reachable-argument',
          messageId: id,
          argument,
          sourceLocation: s.location,
          targetLocation: t.location,
          selectors: Object.fromEntries(assignment),
        });
      for (const argument of [...ta].filter((name) => !sa.has(name)).sort(cmp))
        add({
          code: 'added-reachable-argument',
          messageId: id,
          argument,
          sourceLocation: s.location,
          targetLocation: t.location,
          selectors: Object.fromEntries(assignment),
        });
    };
    const enumerate = (index: number): void => {
      if (overflow) return;
      if (index === names.length) {
        compare();
        return;
      }
      for (const value of choices[index]!) {
        assignment.set(names[index]!, value);
        enumerate(index + 1);
        if (overflow) return;
      }
      assignment.delete(names[index]!);
    };
    enumerate(0);
    if (overflow) {
      inconclusive = true;
      add({
        code: 'incomplete-select',
        messageId: id,
        sourceLocation: s.location,
        targetLocation: t.location,
      });
    }
  }
  return {
    targetLocale: input.targetLocale,
    validatorVersion: ICU_SELECT_FALLBACK_ARGUMENT_LOSS_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
