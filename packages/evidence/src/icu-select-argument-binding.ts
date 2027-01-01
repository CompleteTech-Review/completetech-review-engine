/** Detects changed arguments controlling structurally corresponding ICU selects. */
import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_SELECT_ARGUMENT_BINDING_VERSION = '1.0.0';

export interface IcuSelectArgumentBindingInput {
  readonly targetLocale: string;
  readonly source: readonly FormatJsMessageObservation[];
  readonly target: readonly FormatJsMessageObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export interface IcuSelectArgumentBindingDiagnostic {
  readonly code: 'binding-changed' | 'ambiguous-select' | 'missing-other-branch';
  readonly messageId: string;
  readonly locale: string;
  readonly branchPath: readonly string[];
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly sourceArgument?: string;
  readonly targetArgument?: string;
}

export interface IcuSelectArgumentBindingResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuSelectArgumentBindingDiagnostic[];
}

type Arg = NonNullable<FormatJsMessageObservation['arguments']>[number];
type Branch = NonNullable<Arg['branches']>[number];
interface Node {
  readonly arg: Arg;
  readonly path: readonly string[];
}
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sig = (arg: Arg): string =>
  JSON.stringify([...(arg.branches ?? []).map((b) => b.selector).sort(cmp)]);

function validate(
  items: readonly FormatJsMessageObservation[],
): Map<string, FormatJsMessageObservation> {
  if (!Array.isArray(items) || items.length > FORMATJS_PARITY_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  const map = new Map<string, FormatJsMessageObservation>();
  let nodes = 0;
  const seen = new Set<object>();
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
        const labels = new Set<string>();
        for (const branch of arg.branches) {
          if (
            !branch ||
            typeof branch !== 'object' ||
            seen.has(branch) ||
            typeof branch.selector !== 'string' ||
            branch.selector.length > FORMATJS_PARITY_LIMITS.maxSelectorLength ||
            labels.has(branch.selector)
          )
            throw new Error('invalid input');
          labels.add(branch.selector);
          seen.add(branch);
          walk(branch.arguments, depth + 1);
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
      map.has(item.id)
    )
      throw new Error('invalid input');
    seen.add(item);
    if (item.status === 'parsed') walk(item.arguments ?? [], 0);
    map.set(item.id, item);
  }
  return map;
}

function selects(args: readonly Arg[], prefix: readonly string[], output: Node[]): void {
  for (const arg of args) {
    if (arg.kind === 'select') {
      const path = [...prefix, `select:${sig(arg)}`];
      output.push({ arg, path });
      for (const branch of arg.branches ?? [])
        selects(branch.arguments, [...path, branch.selector], output);
    } else if (arg.kind === 'plural' || arg.kind === 'selectordinal') {
      for (const branch of arg.branches ?? [])
        selects(branch.arguments, [...prefix, `${arg.kind}:${arg.name}`, branch.selector], output);
    }
  }
}

/** Compare parsed observations only; message text and plural intent are never inspected. */
export function compareIcuSelectArgumentBinding(
  input: IcuSelectArgumentBindingInput,
): IcuSelectArgumentBindingResult {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean' ||
    typeof input.targetLocale !== 'string' ||
    !input.targetLocale.trim() ||
    input.targetLocale.length > FORMATJS_PARITY_LIMITS.maxLocaleLength
  )
    throw new Error('invalid input');
  if (
    !Array.isArray(input.requiredMessageIds) ||
    input.requiredMessageIds.length > FORMATJS_PARITY_LIMITS.maxRequiredMessageIds
  )
    throw new Error('resource limit');
  const source = validate(input.source);
  const target = validate(input.target);
  const diagnostics: IcuSelectArgumentBindingDiagnostic[] = [];
  let inconclusive = false;
  for (const id of [...new Set(input.requiredMessageIds)].sort(cmp)) {
    const a = source.get(id);
    const b = target.get(id);
    if (!a || !b || a.status !== 'parsed' || b.status !== 'parsed') {
      inconclusive = true;
      continue;
    }
    const left: Node[] = [];
    const right: Node[] = [];
    selects(a.arguments ?? [], [], left);
    selects(b.arguments ?? [], [], right);
    const groups = (list: Node[]) => {
      const result = new Map<string, Node[]>();
      for (const node of list) {
        const key = JSON.stringify(node.path);
        result.set(key, [...(result.get(key) ?? []), node]);
      }
      return result;
    };
    const l = groups(left);
    const r = groups(right);
    for (const key of [...new Set([...l.keys(), ...r.keys()])].sort(cmp)) {
      const ls = l.get(key) ?? [];
      const rs = r.get(key) ?? [];
      const path = ls[0]?.path ?? rs[0]?.path ?? [];
      if (ls.length !== 1 || rs.length !== 1) {
        if (ls.length || rs.length) {
          inconclusive = true;
          diagnostics.push({
            code: 'ambiguous-select',
            messageId: id,
            locale: input.targetLocale,
            branchPath: path,
            sourceLocation: a.location,
            targetLocation: b.location,
          });
        }
        continue;
      }
      const x = ls[0]!.arg;
      const y = rs[0]!.arg;
      if (
        !(x.branches ?? []).some((branch: Branch) => branch.selector === 'other') ||
        !(y.branches ?? []).some((branch: Branch) => branch.selector === 'other')
      ) {
        diagnostics.push({
          code: 'missing-other-branch',
          messageId: id,
          locale: input.targetLocale,
          branchPath: path,
          sourceLocation: a.location,
          targetLocation: b.location,
        });
      }
      if (x.name !== y.name)
        diagnostics.push({
          code: 'binding-changed',
          messageId: id,
          locale: input.targetLocale,
          branchPath: path,
          sourceLocation: a.location,
          targetLocation: b.location,
          sourceArgument: x.name,
          targetArgument: y.name,
        });
    }
  }
  diagnostics.sort(
    (x, y) =>
      cmp(x.messageId, y.messageId) ||
      cmp(JSON.stringify(x.branchPath), JSON.stringify(y.branchPath)) ||
      cmp(x.code, y.code),
  );
  if (diagnostics.length > FORMATJS_PARITY_LIMITS.maxDiagnostics) throw new Error('resource limit');
  return {
    targetLocale: input.targetLocale,
    validatorVersion: ICU_SELECT_ARGUMENT_BINDING_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
