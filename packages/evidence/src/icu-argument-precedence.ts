/** Offline checks for caller-declared literal ICU argument ordering. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsArgument,
  type FormatJsMessageObservation,
} from './formatjs-placeholder-parity.js';

export const ICU_ARGUMENT_PRECEDENCE_VERSION = '1.0.0';

export interface IcuArgumentPrecedenceContract {
  readonly messageId: string;
  readonly precedence: readonly (readonly [before: string, after: string])[];
  /** Exact locale keys replace `precedence` for that locale. */
  readonly localeOverrides?: Readonly<
    Record<string, readonly (readonly [before: string, after: string])[]>
  >;
}

export interface IcuArgumentPrecedenceInput {
  readonly targetLocale: string;
  readonly source: readonly FormatJsMessageObservation[];
  readonly target: readonly FormatJsMessageObservation[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
  readonly contracts: readonly IcuArgumentPrecedenceContract[];
}

export type IcuArgumentPrecedenceDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'unsupported-syntax'
  | 'missing-argument'
  | 'ambiguous-occurrence'
  | 'reversed-order'
  | 'branch-coverage-changed';

export interface IcuArgumentPrecedenceDiagnostic {
  readonly code: IcuArgumentPrecedenceDiagnosticCode;
  readonly messageId: string;
  readonly locale: string;
  readonly selectorPath?: readonly string[];
  readonly before?: string;
  readonly after?: string;
}

export interface IcuArgumentPrecedenceResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuArgumentPrecedenceDiagnostic[];
}

type Arg = FormatJsArgument;
type Occurrences = Map<string, number[]>;

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function pathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

function inventory(
  items: readonly FormatJsMessageObservation[],
): Map<string, FormatJsMessageObservation> {
  if (!Array.isArray(items) || items.length > FORMATJS_PARITY_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  const result = new Map<string, FormatJsMessageObservation>();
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
        !arg ||
        typeof arg !== 'object' ||
        seen.has(arg) ||
        ++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory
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
      result.has(item.id)
    )
      throw new Error('invalid input');
    seen.add(item);
    if (item.status === 'parsed') visit(item.arguments ?? [], 0);
    result.set(item.id, item);
  }
  return result;
}

function collect(
  args: readonly Arg[],
  prefix: readonly string[],
  out: Map<string, Occurrences>,
  reachable: Set<string>,
): void {
  reachable.add(pathKey(prefix));
  const direct = new Map<string, number[]>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    direct.set(arg.name, [...(direct.get(arg.name) ?? []), index]);
  }
  for (const [name, indexes] of direct) {
    const k = pathKey(prefix);
    const entries = out.get(name) ?? new Map<string, number[]>();
    entries.set(k, indexes);
    out.set(name, entries);
  }
  for (const arg of args)
    if (arg.branches) {
      for (const branch of arg.branches)
        collect(branch.arguments, [...prefix, `${arg.name}=${branch.selector}`], out, reachable);
    }
}

function readPairs(value: unknown): readonly (readonly [string, string])[] {
  if (!Array.isArray(value) || value.length > FORMATJS_PARITY_LIMITS.maxDistinctArgumentsPerMessage)
    throw new Error('invalid input');
  const pairs: (readonly [string, string])[] = [];
  for (const pair of value) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      pair.some(
        (x) =>
          typeof x !== 'string' || !x || x.length > FORMATJS_PARITY_LIMITS.maxArgumentNameLength,
      ) ||
      pair[0] === pair[1]
    )
      throw new Error('invalid input');
    pairs.push([pair[0], pair[1]]);
  }
  return pairs;
}

export function compareIcuArgumentPrecedence(
  input: IcuArgumentPrecedenceInput,
): IcuArgumentPrecedenceResult {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.sourceComplete !== 'boolean' ||
    typeof input.targetComplete !== 'boolean' ||
    typeof input.targetLocale !== 'string' ||
    !input.targetLocale.trim() ||
    input.targetLocale.length > FORMATJS_PARITY_LIMITS.maxLocaleLength ||
    !Array.isArray(input.requiredMessageIds) ||
    input.requiredMessageIds.length > FORMATJS_PARITY_LIMITS.maxRequiredMessageIds ||
    !Array.isArray(input.contracts)
  )
    throw new Error('invalid input');
  const source = inventory(input.source);
  const target = inventory(input.target);
  const contracts = new Map<string, IcuArgumentPrecedenceContract>();
  for (const contract of input.contracts) {
    if (!contract || typeof contract.messageId !== 'string' || contracts.has(contract.messageId))
      throw new Error('invalid input');
    readPairs(contract.precedence);
    if (contract.localeOverrides !== undefined) {
      if (
        !contract.localeOverrides ||
        typeof contract.localeOverrides !== 'object' ||
        Array.isArray(contract.localeOverrides)
      )
        throw new Error('invalid input');
      for (const [locale, pairs] of Object.entries(contract.localeOverrides)) {
        if (!locale || locale.length > FORMATJS_PARITY_LIMITS.maxLocaleLength)
          throw new Error('invalid input');
        readPairs(pairs);
      }
    }
    contracts.set(contract.messageId, contract);
  }
  const diagnostics: IcuArgumentPrecedenceDiagnostic[] = [];
  let inconclusive = false;
  const add = (d: IcuArgumentPrecedenceDiagnostic): void => {
    if (diagnostics.length >= FORMATJS_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(d);
  };
  for (const id of [...new Set(input.requiredMessageIds)].sort(cmp)) {
    if (typeof id !== 'string' || id.length > FORMATJS_PARITY_LIMITS.maxMessageIdLength)
      throw new Error('invalid input');
    const contract = contracts.get(id);
    if (!contract) continue;
    const s = source.get(id);
    const t = target.get(id);
    if (!s || !t) {
      const complete = !s ? input.sourceComplete : input.targetComplete;
      add({
        code: complete ? (!s ? 'missing-source-message' : 'missing-message') : 'unknown-message',
        messageId: id,
        locale: input.targetLocale,
      });
      inconclusive ||= !complete;
      continue;
    }
    if (s.status !== 'parsed' || t.status !== 'parsed') {
      inconclusive = true;
      add({ code: 'unsupported-syntax', messageId: id, locale: input.targetLocale });
      continue;
    }
    const pairs = readPairs(contract.localeOverrides?.[input.targetLocale] ?? contract.precedence);
    const so: Map<string, Occurrences> = new Map();
    const to: Map<string, Occurrences> = new Map();
    const sr = new Set<string>();
    const tr = new Set<string>();
    collect(s.arguments ?? [], [], so, sr);
    collect(t.arguments ?? [], [], to, tr);
    for (const [before, after] of pairs) {
      const sourcePaths = [...(so.get(before)?.keys() ?? [])].filter((path) =>
        so.get(after)?.has(path),
      );
      const targetPaths = [...(to.get(before)?.keys() ?? [])].filter((path) =>
        to.get(after)?.has(path),
      );
      const allPaths = [...new Set([...sourcePaths, ...targetPaths])].sort(cmp);
      for (const key of allPaths) {
        const sp = so.get(before)?.get(key);
        const sq = so.get(after)?.get(key);
        const tp = to.get(before)?.get(key);
        const tq = to.get(after)?.get(key);
        const selectorPath = JSON.parse(key) as string[];
        if (
          (sourcePaths.includes(key) && !tr.has(key)) ||
          (targetPaths.includes(key) && !sr.has(key))
        ) {
          add({
            code: 'branch-coverage-changed',
            messageId: id,
            locale: input.targetLocale,
            selectorPath,
            before,
            after,
          });
          continue;
        }
        if (!sp?.length || !sq?.length || !tp?.length || !tq?.length) {
          add({
            code: 'missing-argument',
            messageId: id,
            locale: input.targetLocale,
            selectorPath,
            before,
            after,
          });
          continue;
        }
        if (!sp?.length || !sq?.length || !tp?.length || !tq?.length) {
          add({
            code: 'missing-argument',
            messageId: id,
            locale: input.targetLocale,
            selectorPath,
            before,
            after,
          });
          continue;
        }
        if (sp.length !== 1 || sq.length !== 1 || tp.length !== 1 || tq.length !== 1) {
          add({
            code: 'ambiguous-occurrence',
            messageId: id,
            locale: input.targetLocale,
            selectorPath,
            before,
            after,
          });
          continue;
        }
        if (tp[0]! > tq[0]!)
          add({
            code: 'reversed-order',
            messageId: id,
            locale: input.targetLocale,
            selectorPath,
            before,
            after,
          });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.messageId, b.messageId) ||
      cmp(pathKey(a.selectorPath ?? []), pathKey(b.selectorPath ?? [])) ||
      cmp(a.code, b.code) ||
      cmp(a.before ?? '', b.before ?? ''),
  );
  return {
    targetLocale: input.targetLocale,
    validatorVersion: ICU_ARGUMENT_PRECEDENCE_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
