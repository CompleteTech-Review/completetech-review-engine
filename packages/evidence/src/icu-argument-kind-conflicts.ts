/** Offline checks for incompatible uses of named arguments in parsed ICU messages. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsArgument,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_ARGUMENT_KIND_CONFLICTS_VERSION = '1.0.0';

export const ICU_ARGUMENT_KIND_CONFLICTS_LIMITS = {
  maxMessagesPerInventory: FORMATJS_PARITY_LIMITS.maxMessagesPerInventory,
  maxMessageIdLength: FORMATJS_PARITY_LIMITS.maxMessageIdLength,
  maxFilePathLength: FORMATJS_PARITY_LIMITS.maxFilePathLength,
  maxReasonLength: FORMATJS_PARITY_LIMITS.maxReasonLength,
  maxArgumentNameLength: FORMATJS_PARITY_LIMITS.maxArgumentNameLength,
  maxSelectorLength: FORMATJS_PARITY_LIMITS.maxSelectorLength,
  maxArgumentsPerNode: FORMATJS_PARITY_LIMITS.maxArgumentsPerNode,
  maxBranchesPerArgument: FORMATJS_PARITY_LIMITS.maxBranchesPerArgument,
  maxNestingDepth: FORMATJS_PARITY_LIMITS.maxNestingDepth,
  maxNodesPerInventory: FORMATJS_PARITY_LIMITS.maxNodesPerInventory,
  maxDistinctArgumentsPerMessage: FORMATJS_PARITY_LIMITS.maxDistinctArgumentsPerMessage,
  maxTotalCharacters: FORMATJS_PARITY_LIMITS.maxTotalCharacters,
  maxDiagnostics: FORMATJS_PARITY_LIMITS.maxDiagnostics,
} as const;

export interface IcuArgumentKindConflictInput {
  readonly target: readonly FormatJsMessageObservation[];
  /** Unordered pairs of kinds whose reuse is accepted by the caller's policy. */
  readonly compatibleKindPairs: readonly (readonly [string, string])[];
}

export interface IcuArgumentKindConflictDiagnostic {
  readonly code:
    | 'incompatible-argument-kinds'
    | 'syntax-unavailable'
    | 'unsupported-syntax'
    | 'ambiguous-reachability';
  readonly messageId: string;
  readonly argument?: string;
  readonly firstKind?: string;
  readonly secondKind?: string;
  readonly firstLocation?: FormatJsSourceLocation;
  readonly secondLocation?: FormatJsSourceLocation;
  readonly selectorPath?: readonly string[];
  readonly reason?: string;
}

export interface IcuArgumentKindConflictsResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuArgumentKindConflictDiagnostic[];
}

interface Occurrence {
  readonly name: string;
  readonly kind: string;
  readonly location: FormatJsSourceLocation;
  readonly guards: ReadonlyMap<string, string>;
  readonly path: readonly string[];
}

const SUPPORTED_KINDS = new Set([
  'argument',
  'number',
  'date',
  'time',
  'plural',
  'select',
  'selectordinal',
]);
const BRANCHING_KINDS = new Set(['plural', 'select', 'selectordinal']);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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

function boundedString(value: unknown, max: number, empty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  if (!empty && !value.trim()) throw new Error('invalid input');
  return value;
}

function validateLocation(raw: unknown, seen: Set<object>): FormatJsSourceLocation {
  if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
  seen.add(raw);
  const file = boundedString(raw.file, ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxFilePathLength);
  if (typeof raw.line !== 'number' || !Number.isSafeInteger(raw.line) || raw.line < 1)
    throw new Error('invalid input');
  if (
    raw.column !== undefined &&
    (typeof raw.column !== 'number' || !Number.isSafeInteger(raw.column) || raw.column < 1)
  )
    throw new Error('invalid input');
  return raw.column === undefined
    ? { file, line: raw.line }
    : { file, line: raw.line, column: raw.column };
}

function compatiblePairs(raw: unknown): Set<string> {
  dense(raw);
  if (raw.length > ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxNodesPerInventory)
    throw new Error('resource limit');
  const result = new Set<string>();
  for (const pair of raw) {
    dense(pair);
    if (pair.length !== 2) throw new Error('invalid input');
    const a = boundedString(pair[0], ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxArgumentNameLength);
    const b = boundedString(pair[1], ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxArgumentNameLength);
    result.add(JSON.stringify([a, b].sort(cmp)));
  }
  return result;
}

function validateObservation(
  raw: unknown,
  seen: Set<object>,
): {
  id: string;
  location: FormatJsSourceLocation;
  status: string;
  arguments?: readonly FormatJsArgument[];
} {
  if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
  seen.add(raw);
  const id = boundedString(raw.id, ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxMessageIdLength, true);
  const location = validateLocation(raw.location, seen);
  if (raw.status !== 'parsed' && raw.status !== 'unavailable' && raw.status !== 'unsupported')
    throw new Error('invalid input');
  if (raw.reason !== undefined)
    boundedString(raw.reason, ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxReasonLength, true);
  if (raw.status !== 'parsed') {
    if (raw.arguments !== undefined) throw new Error('invalid input');
    return { id, location, status: raw.status };
  }
  const names = new Set<string>();
  let nodes = 0;
  let chars = id.length + location.file.length;
  const walk = (value: unknown, depth: number): readonly FormatJsArgument[] => {
    dense(value);
    if (
      depth > ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxNestingDepth ||
      value.length > ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxArgumentsPerNode
    )
      throw new Error('resource limit');
    const output: FormatJsArgument[] = [];
    for (const item of value) {
      if (!plain(item) || seen.has(item)) throw new Error('invalid input');
      seen.add(item);
      if (++nodes > ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxNodesPerInventory)
        throw new Error('resource limit');
      const name = boundedString(
        item.name,
        ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxArgumentNameLength,
      );
      const kind = boundedString(
        item.kind,
        ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxArgumentNameLength,
      );
      chars += name.length + kind.length;
      names.add(name);
      if (
        names.size > ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxDistinctArgumentsPerMessage ||
        chars > ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxTotalCharacters
      )
        throw new Error('resource limit');
      let branches: FormatJsArgument['branches'];
      if (item.branches !== undefined) {
        dense(item.branches);
        if (item.branches.length > ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxBranchesPerArgument)
          throw new Error('resource limit');
        branches = item.branches.map((branch: unknown) => {
          if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
          seen.add(branch);
          const selector = boundedString(
            branch.selector,
            ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxSelectorLength,
          );
          chars += selector.length;
          if (chars > ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxTotalCharacters)
            throw new Error('resource limit');
          return { selector, arguments: walk(branch.arguments, depth + 1) };
        });
      }
      output.push({ name, kind, ...(branches !== undefined ? { branches } : {}) });
    }
    return output;
  };
  if (raw.arguments === undefined) throw new Error('invalid input');
  return { id, location, status: raw.status, arguments: walk(raw.arguments, 0) };
}

function guardsOverlap(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  for (const [key, selector] of a) if (b.has(key) && b.get(key) !== selector) return false;
  return true;
}

/** Checks a bounded inventory of decoded observations; no message text is accepted or emitted. */
export function checkIcuArgumentKindConflicts(
  input: IcuArgumentKindConflictInput,
): IcuArgumentKindConflictsResult {
  const seen = new Set<object>();
  const pairs = compatiblePairs(input.compatibleKindPairs);
  dense(input.target);
  if (input.target.length > ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  const ids = new Set<string>();
  const diagnostics: IcuArgumentKindConflictDiagnostic[] = [];
  let inconclusive = false;
  const add = (diagnostic: IcuArgumentKindConflictDiagnostic): void => {
    if (diagnostics.length >= ICU_ARGUMENT_KIND_CONFLICTS_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  for (const raw of input.target) {
    const observation = validateObservation(raw, seen);
    if (ids.has(observation.id)) throw new Error('duplicate message id');
    ids.add(observation.id);
    if (observation.status !== 'parsed') {
      inconclusive = true;
      add({
        code: observation.status === 'unavailable' ? 'syntax-unavailable' : 'unsupported-syntax',
        messageId: observation.id,
        secondLocation: observation.location,
        reason: observation.status === 'unavailable' ? 'parse-unavailable' : 'unsupported-parse',
      });
      continue;
    }
    const occurrences: Occurrence[] = [];
    let unsupported = false;
    let ambiguous = false;
    const walk = (
      args: readonly FormatJsArgument[],
      guards: Map<string, string>,
      path: string[],
    ): void => {
      args.forEach((arg, index) => {
        if (!SUPPORTED_KINDS.has(arg.kind)) unsupported = true;
        occurrences.push({
          name: arg.name,
          kind: arg.kind,
          location: observation.location,
          guards: new Map(guards),
          path,
        });
        if (arg.branches?.length) {
          if (!BRANCHING_KINDS.has(arg.kind)) unsupported = true;
          const selectors = new Set<string>();
          for (const branch of arg.branches) {
            if (selectors.has(branch.selector)) ambiguous = true;
            selectors.add(branch.selector);
          }
          arg.branches.forEach((branch) => {
            const key = JSON.stringify([...path, `${arg.kind}:${arg.name}#${index}`]);
            const next = new Map(guards);
            next.set(key, branch.selector);
            walk(branch.arguments, next, [...path, `${arg.name}=${branch.selector}`]);
          });
        } else if (BRANCHING_KINDS.has(arg.kind)) unsupported = true;
      });
    };
    walk(observation.arguments ?? [], new Map(), []);
    if (unsupported) {
      inconclusive = true;
      add({
        code: 'unsupported-syntax',
        messageId: observation.id,
        secondLocation: observation.location,
        reason: 'unsupported-argument-kind-or-branches',
      });
    }
    if (ambiguous) {
      inconclusive = true;
      add({
        code: 'ambiguous-reachability',
        messageId: observation.id,
        secondLocation: observation.location,
      });
    }
    for (let i = 0; i < occurrences.length; i++)
      for (let j = i + 1; j < occurrences.length; j++) {
        const first = occurrences[i]!;
        const second = occurrences[j]!;
        if (
          first.name !== second.name ||
          first.kind === second.kind ||
          !guardsOverlap(first.guards, second.guards)
        )
          continue;
        if (pairs.has(JSON.stringify([first.kind, second.kind].sort(cmp)))) continue;
        add({
          code: 'incompatible-argument-kinds',
          messageId: observation.id,
          argument: first.name,
          firstKind: first.kind,
          secondKind: second.kind,
          firstLocation: first.location,
          secondLocation: second.location,
          selectorPath: second.path,
        });
      }
  }
  diagnostics.sort((a, b) =>
    cmp(
      JSON.stringify([
        a.messageId,
        a.selectorPath ?? [],
        a.argument ?? '',
        a.firstKind ?? '',
        a.secondKind ?? '',
        a.code,
      ]),
      JSON.stringify([
        b.messageId,
        b.selectorPath ?? [],
        b.argument ?? '',
        b.firstKind ?? '',
        b.secondKind ?? '',
        b.code,
      ]),
    ),
  );
  return {
    validatorVersion: ICU_ARGUMENT_KIND_CONFLICTS_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
