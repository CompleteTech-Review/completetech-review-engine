/** Offline detection of arguments lost from retained exact ICU plural branches. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsArgument,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

const VERSION = '1.0.0';
const EXACT_NUMERIC_SELECTOR_RE = /^=(\d+)(?:\.(\d+))?$/;

export interface IcuExactBranchArgumentsInput {
  readonly source: FormatJsMessageObservation;
  readonly target: FormatJsMessageObservation;
}

export interface IcuExactBranchArgumentDiagnostic {
  readonly code:
    | 'missing-exact-branch-argument'
    | 'syntax-unavailable'
    | 'unsupported-syntax'
    | 'uncertain-comparison';
  readonly messageId: string;
  readonly selectorPath?: readonly string[];
  readonly targetSelector?: string;
  readonly targetLocation: FormatJsSourceLocation;
  readonly argument?: string;
  readonly kind?: string;
  readonly reason?: string;
}

export interface IcuExactBranchArgumentsResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuExactBranchArgumentDiagnostic[];
}

interface PluralNode {
  readonly key: string;
  readonly path: readonly string[];
  readonly name: string;
  readonly kind: 'plural' | 'selectordinal';
  readonly offset: number;
  readonly branches: ReadonlyMap<
    string,
    { readonly label: string; readonly args: Map<string, Set<string>> }
  >;
  readonly ambiguous: boolean;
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

function bounded(value: unknown, max: number, nonempty = true): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  if (nonempty ? !value.trim() : !value) throw new Error('invalid input');
  return value;
}

function canonicalExact(selector: string): string | undefined {
  const match = EXACT_NUMERIC_SELECTOR_RE.exec(selector);
  if (!match) return undefined;
  const whole = match[1]!.replace(/^0+(?=\d)/, '');
  const fraction = (match[2] ?? '').replace(/0+$/, '');
  return `=${whole}${fraction ? `.${fraction}` : ''}`;
}

function allArgs(args: readonly FormatJsArgument[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (name: string, kind: string) => {
    let kinds = out.get(name);
    if (!kinds) out.set(name, (kinds = new Set()));
    kinds.add(kind);
  };
  for (const arg of args) {
    add(arg.name, arg.kind);
    for (const branch of arg.branches ?? []) {
      for (const [name, kinds] of allArgs(branch.arguments))
        for (const kind of kinds) add(name, kind);
    }
  }
  return out;
}

function extract(observation: FormatJsMessageObservation): {
  nodes: Map<string, PluralNode>;
  unsupported: boolean;
} {
  const nodes = new Map<string, PluralNode>();
  const ambiguousKeys = new Set<string>();
  let unsupported = false;
  const walk = (
    args: readonly FormatJsArgument[],
    path: readonly string[],
    depth: number,
  ): void => {
    if (depth > FORMATJS_PARITY_LIMITS.maxNestingDepth) throw new Error('resource limit');
    dense(args);
    if (args.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode) throw new Error('resource limit');
    for (const raw of args) {
      if (!plain(raw)) throw new Error('invalid input');
      const arg = raw as unknown as FormatJsArgument & { readonly offset?: unknown };
      const nextPath = [...path, arg.name];
      if (
        !['argument', 'number', 'date', 'time', 'plural', 'select', 'selectordinal'].includes(
          arg.kind,
        )
      )
        unsupported = true;
      if (['plural', 'select', 'selectordinal'].includes(arg.kind) && !arg.branches?.length)
        unsupported = true;
      if (arg.branches && !['plural', 'select', 'selectordinal'].includes(arg.kind))
        unsupported = true;
      if (arg.kind === 'plural' || arg.kind === 'selectordinal') {
        const offset = arg.offset === undefined ? 0 : arg.offset;
        if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
          throw new Error('invalid input');
        const context = JSON.stringify([path, arg.name, arg.kind]);
        const counts = new Map<string, number>();
        for (const branch of arg.branches ?? []) {
          const exact = canonicalExact(branch.selector);
          if (exact) counts.set(exact, (counts.get(exact) ?? 0) + 1);
        }
        const branches = new Map<string, { label: string; args: Map<string, Set<string>> }>();
        for (const branch of arg.branches ?? []) {
          const exact = canonicalExact(branch.selector);
          if (exact)
            branches.set(exact, { label: branch.selector, args: allArgs(branch.arguments) });
        }
        const ambiguous = [...counts.values()].some((count) => count > 1);
        if (nodes.has(context) || ambiguousKeys.has(context)) {
          nodes.delete(context);
          ambiguousKeys.add(context);
        } else if (!ambiguous) {
          nodes.set(context, {
            key: context,
            path: nextPath,
            name: arg.name,
            kind: arg.kind,
            offset,
            branches,
            ambiguous: false,
          });
        } else {
          nodes.set(context, {
            key: context,
            path: nextPath,
            name: arg.name,
            kind: arg.kind,
            offset,
            branches,
            ambiguous: true,
          });
        }
      }
      const selectorCounts = new Map<string, number>();
      for (const branch of arg.branches ?? [])
        selectorCounts.set(branch.selector, (selectorCounts.get(branch.selector) ?? 0) + 1);
      for (const branch of arg.branches ?? []) {
        if (
          (selectorCounts.get(branch.selector) ?? 0) > 1 &&
          branch.arguments.some(
            (child) =>
              child.kind === 'plural' || child.kind === 'selectordinal' || child.kind === 'select',
          )
        )
          continue;
        walk(branch.arguments, [...nextPath, `${arg.kind}:${branch.selector}`], depth + 1);
      }
    }
  };
  walk(observation.arguments ?? [], [], 0);
  return { nodes, unsupported };
}

function validate(observation: FormatJsMessageObservation, seen: Set<object>): void {
  if (
    !plain(observation) ||
    typeof observation.id !== 'string' ||
    observation.id.length > FORMATJS_PARITY_LIMITS.maxMessageIdLength
  )
    throw new Error('invalid input');
  if (seen.has(observation)) throw new Error('invalid input');
  seen.add(observation);
  if (
    !plain(observation.location) ||
    typeof observation.location.file !== 'string' ||
    observation.location.file.length > FORMATJS_PARITY_LIMITS.maxFilePathLength ||
    !Number.isSafeInteger(observation.location.line) ||
    observation.location.line < 1 ||
    (observation.location.column !== undefined &&
      (!Number.isSafeInteger(observation.location.column) || observation.location.column < 1))
  )
    throw new Error('invalid input');
  if (seen.has(observation.location)) throw new Error('invalid input');
  seen.add(observation.location);
  if (!['parsed', 'unavailable', 'unsupported'].includes(observation.status))
    throw new Error('invalid input');
  if (observation.status !== 'parsed') return;
  let nodes = 0;
  let characters = observation.id.length + observation.location.file.length;
  const names = new Set<string>();
  const walk = (args: unknown, depth: number): void => {
    if (depth > FORMATJS_PARITY_LIMITS.maxNestingDepth) throw new Error('resource limit');
    dense(args);
    if (seen.has(args)) throw new Error('invalid input');
    seen.add(args);
    if (args.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode) throw new Error('resource limit');
    for (const raw of args) {
      if (!plain(raw)) throw new Error('invalid input');
      if (seen.has(raw)) throw new Error('invalid input');
      seen.add(raw);
      const name = bounded(raw.name, FORMATJS_PARITY_LIMITS.maxArgumentNameLength, false);
      const kind = bounded(raw.kind, FORMATJS_PARITY_LIMITS.maxArgumentNameLength, false);
      characters += name.length + kind.length;
      if (
        ++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory ||
        characters > FORMATJS_PARITY_LIMITS.maxTotalCharacters
      )
        throw new Error('resource limit');
      names.add(name);
      if (names.size > FORMATJS_PARITY_LIMITS.maxDistinctArgumentsPerMessage)
        throw new Error('resource limit');
      if (raw.branches !== undefined) {
        dense(raw.branches);
        if (seen.has(raw.branches)) throw new Error('invalid input');
        seen.add(raw.branches);
        if (raw.branches.length > FORMATJS_PARITY_LIMITS.maxBranchesPerArgument)
          throw new Error('resource limit');
        for (const branch of raw.branches) {
          if (!plain(branch)) throw new Error('invalid input');
          if (seen.has(branch)) throw new Error('invalid input');
          seen.add(branch);
          const selector = bounded(
            branch.selector,
            FORMATJS_PARITY_LIMITS.maxSelectorLength,
            false,
          );
          characters += selector.length;
          if (
            ++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory ||
            characters > FORMATJS_PARITY_LIMITS.maxTotalCharacters
          )
            throw new Error('resource limit');
          walk(branch.arguments, depth + 1);
        }
      }
    }
  };
  walk(observation.arguments, 0);
}

/** Internal helper; accepts decoded observations and never returns raw messages. */
export function compareIcuExactBranchArguments(
  input: IcuExactBranchArgumentsInput,
): IcuExactBranchArgumentsResult {
  const { source, target } = input;
  if (source === target || !source || !target || source.id !== target.id || !source.id)
    throw new Error('invalid input');
  const seen = new Set<object>();
  validate(source, seen);
  validate(target, seen);
  const result = (
    status: IcuExactBranchArgumentsResult['status'],
    diagnostics: IcuExactBranchArgumentDiagnostic[],
  ): IcuExactBranchArgumentsResult => ({
    validatorVersion: VERSION,
    evidenceLevel: 'static_tool',
    status,
    diagnostics,
  });
  if (source.status !== 'parsed' || target.status !== 'parsed')
    return result('inconclusive', [
      {
        code:
          source.status === 'unavailable' || target.status === 'unavailable'
            ? 'syntax-unavailable'
            : 'unsupported-syntax',
        messageId: source.id,
        targetLocation: target.location,
        reason: 'parse-unavailable-or-unsupported',
      },
    ]);
  const s = extract(source);
  const t = extract(target);
  if (s.unsupported || t.unsupported)
    return result('inconclusive', [
      {
        code: 'unsupported-syntax',
        messageId: source.id,
        targetLocation: target.location,
        reason: 'unsupported-argument-tree',
      },
    ]);
  const diagnostics: IcuExactBranchArgumentDiagnostic[] = [];
  let uncertain = false;
  for (const [key, sourceNode] of s.nodes) {
    const targetNode = t.nodes.get(key);
    if (
      !targetNode ||
      sourceNode.ambiguous ||
      targetNode.ambiguous ||
      sourceNode.kind !== targetNode.kind ||
      sourceNode.offset !== targetNode.offset
    ) {
      if (sourceNode.branches.size || targetNode?.branches.size) uncertain = true;
      continue;
    }
    for (const [selector, sourceBranch] of sourceNode.branches) {
      const targetBranch = targetNode.branches.get(selector);
      if (!targetBranch) {
        uncertain = true;
        continue;
      }
      for (const [argument, kinds] of sourceBranch.args)
        for (const kind of kinds) {
          if (targetBranch.args.get(argument)?.has(kind)) continue;
          const survivesElsewhere = [...targetNode.branches].some(
            ([other, branch]) => other !== selector && branch.args.get(argument)?.has(kind),
          );
          if (survivesElsewhere)
            diagnostics.push({
              code: 'missing-exact-branch-argument',
              messageId: source.id,
              selectorPath: sourceNode.path,
              targetSelector: targetBranch.label,
              targetLocation: target.location,
              argument,
              kind,
            });
        }
    }
  }
  if (uncertain)
    diagnostics.push({
      code: 'uncertain-comparison',
      messageId: source.id,
      targetLocation: target.location,
      reason: 'missing-or-ambiguous-exact-selector-evidence',
    });
  diagnostics.sort((a, b) =>
    cmp(
      JSON.stringify([
        a.selectorPath ?? [],
        a.targetSelector ?? '',
        a.argument ?? '',
        a.kind ?? '',
        a.code,
      ]),
      JSON.stringify([
        b.selectorPath ?? [],
        b.targetSelector ?? '',
        b.argument ?? '',
        b.kind ?? '',
        b.code,
      ]),
    ),
  );
  if (diagnostics.length > FORMATJS_PARITY_LIMITS.maxDiagnostics) throw new Error('resource limit');
  return result(uncertain ? 'inconclusive' : 'checked', diagnostics);
}
