/** Offline comparison of selector bindings at caller-matched ICU sites. */
import {
  FORMATJS_PARITY_LIMITS as limits,
  type FormatJsArgument,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export interface IcuSelectorArgument extends FormatJsArgument {
  /** Stable structural role among siblings, independent of position and variable name. */
  readonly siteId?: string;
  readonly location?: FormatJsSourceLocation;
  readonly branches?: readonly {
    readonly selector: string;
    readonly arguments: readonly IcuSelectorArgument[];
  }[];
}

export interface IcuSelectorObservation extends FormatJsMessageObservation {
  readonly arguments?: readonly IcuSelectorArgument[];
}

export interface IcuSelectorArgumentSwapInput {
  readonly source: IcuSelectorObservation;
  readonly target: IcuSelectorObservation;
}

type SelectorKind = 'select' | 'plural' | 'selectordinal';
interface BranchStep {
  readonly siteId: string;
  readonly kind: SelectorKind;
  readonly selector: string;
}

interface BindingChange {
  readonly siteId: string;
  readonly kind: SelectorKind;
  readonly branchPath: readonly BranchStep[];
  readonly sourceArgument: string;
  readonly targetArgument: string;
  readonly sourceLocation: FormatJsSourceLocation;
  readonly targetLocation: FormatJsSourceLocation;
}

export type IcuSelectorArgumentSwapDiagnostic = {
  readonly messageId: string;
  readonly sourceLocation: FormatJsSourceLocation;
  readonly targetLocation: FormatJsSourceLocation;
} & (
  | {
      readonly code: 'selector-argument-swap';
      readonly sites: readonly [BindingChange, BindingChange];
    }
  | {
      readonly code: 'syntax-unavailable' | 'unsupported-syntax' | 'uncertain-comparison';
      readonly reason: string;
    }
);

export interface IcuSelectorArgumentSwapResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuSelectorArgumentSwapDiagnostic[];
}

interface Site {
  name: string;
  kind: SelectorKind;
  location: FormatJsSourceLocation;
  branches: Map<string, Scope>;
}
type Scope = Map<string, Site>;

const exactNumber = /^=\d+(?:\.\d+)?$/;
const proseKinds = new Set(['argument', 'number', 'date', 'time']);

function checkObject(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid input');
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) throw new Error('invalid input');
}

function checkList(value: unknown, limit: number): void {
  if (!Array.isArray(value)) throw new Error('invalid input');
  if (value.length > limit) throw new Error('resource limit');
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
  }
}

function normalize(message: IcuSelectorObservation) {
  let nodes = 0;
  let characters = 0;
  let uncertain = false;
  let unsupported = false;
  const names = new Set<string>();
  const empty: Scope = new Map();

  function text(value: string, limit: number): string {
    if (typeof value !== 'string') throw new Error('invalid input');
    characters += value.length;
    if (value.length > limit || characters > limits.maxTotalCharacters)
      throw new Error('resource limit');
    if (!value.trim()) throw new Error('invalid input');
    return value;
  }
  function location(value: FormatJsSourceLocation): FormatJsSourceLocation {
    checkObject(value);
    const file = text(value.file, limits.maxFilePathLength);
    const { line, column } = value;
    if (
      !Number.isSafeInteger(line) ||
      line < 1 ||
      (column !== undefined && (!Number.isSafeInteger(column) || column < 1))
    )
      throw new Error('invalid input');
    return column === undefined ? { file, line } : { file, line, column };
  }

  checkObject(message);
  const id = text(message.id, limits.maxMessageIdLength);
  const fallback = location(message.location);
  if (message.reason !== undefined) text(message.reason, limits.maxReasonLength);
  if (
    message.status !== 'parsed' &&
    message.status !== 'unavailable' &&
    message.status !== 'unsupported'
  )
    throw new Error('invalid input');

  function walk(args: readonly IcuSelectorArgument[], depth: number): Scope {
    if (depth > limits.maxNestingDepth) throw new Error('resource limit');
    checkList(args, limits.maxArgumentsPerNode);
    if (!args.length) return empty;
    nodes += args.length;
    if (nodes > limits.maxNodesPerInventory) throw new Error('resource limit');
    const sites: Scope = new Map();
    for (const arg of args) {
      checkObject(arg);
      const name = text(arg.name, limits.maxArgumentNameLength);
      const kind = text(arg.kind, limits.maxArgumentNameLength);
      names.add(name);
      if (names.size > limits.maxDistinctArgumentsPerMessage) throw new Error('resource limit');
      const loc = arg.location === undefined ? fallback : location(arg.location);
      const { siteId } = arg;
      if (siteId !== undefined) text(siteId, limits.maxArgumentNameLength);
      if (arg.branches !== undefined) checkList(arg.branches, limits.maxBranchesPerArgument);
      const branches = new Map<string, Scope>();
      const labels = new Set<string>();
      for (const branch of arg.branches ?? []) {
        checkObject(branch);
        const label = text(branch.selector, limits.maxSelectorLength);
        if (labels.has(label)) uncertain = true;
        labels.add(label);
        const children = walk(branch.arguments, depth + 1);
        if (kind === 'select' || exactNumber.test(label)) branches.set(label, children);
        else if (children.size || label.startsWith('=')) uncertain = true;
      }
      if (kind !== 'select' && kind !== 'plural' && kind !== 'selectordinal') {
        if (!proseKinds.has(kind) || labels.size) unsupported = true;
      } else if (!labels.size) unsupported = true;
      else if (siteId === undefined || sites.has(siteId)) uncertain = true;
      else sites.set(siteId, { name, kind, location: loc, branches });
    }
    return sites;
  }

  const sites = message.status === 'parsed' ? walk(message.arguments!, 0) : empty;
  return { id, location: fallback, sites, unsupported, uncertain };
}

export function compareIcuSelectorArgumentSwap(
  input: IcuSelectorArgumentSwapInput,
): IcuSelectorArgumentSwapResult {
  checkObject(input);
  const source = normalize(input.source);
  const target = normalize(input.target);
  if (source.id !== target.id) throw new Error('invalid input');
  const provenance = {
    messageId: source.id,
    sourceLocation: source.location,
    targetLocation: target.location,
  };
  const metadata = { validatorVersion: '1.0.0', evidenceLevel: 'static_tool' } as const;
  function inconclusive(
    code: 'syntax-unavailable' | 'unsupported-syntax' | 'uncertain-comparison',
    reason: string,
  ): IcuSelectorArgumentSwapResult {
    return { ...metadata, status: 'inconclusive', diagnostics: [{ ...provenance, code, reason }] };
  }
  if (input.source.status === 'unavailable' || input.target.status === 'unavailable')
    return inconclusive('syntax-unavailable', 'parse-unavailable');
  if (input.source.status === 'unsupported' || input.target.status === 'unsupported')
    return inconclusive('unsupported-syntax', 'unsupported-parse');
  if (source.unsupported || target.unsupported)
    return inconclusive('unsupported-syntax', 'unsupported-argument-tree');
  if (source.uncertain || target.uncertain)
    return inconclusive('uncertain-comparison', 'unknown-structure');

  const changes: BindingChange[] = [];
  const partners = new Map<BindingChange, BindingChange>();
  let ambiguous = false;
  function pair(a: BindingChange, b: BindingChange): void {
    if (partners.has(a) || partners.has(b)) ambiguous = true;
    partners.set(a, b);
    partners.set(b, a);
  }

  // Index both directions together. Duplicate inverse candidates cannot be
  // disambiguated by traversal order or by the position of translated prose.
  function matchGroup(group: BindingChange[]): void {
    if (group.length < 2) return;
    const byNames = new Map<string, BindingChange[]>();
    for (const change of group) {
      const key = JSON.stringify([change.sourceArgument, change.targetArgument].sort());
      const bucket = byNames.get(key) ?? [];
      bucket.push(change);
      byNames.set(key, bucket);
    }
    for (const bucket of byNames.values()) {
      const first = bucket[0]!;
      const inverse = bucket.find((other) => other.sourceArgument === first.targetArgument);
      if (!inverse) continue;
      if (bucket.length > 2) ambiguous = true;
      else pair(first, inverse);
    }
  }

  function matchScope(
    left: Scope,
    right: Scope,
    path: BranchStep[],
    ancestors: readonly BindingChange[],
  ): BindingChange[] | undefined {
    if (left.size !== right.size) return undefined;
    const siblings: BindingChange[] = [];
    for (const siteId of [...left.keys()].sort()) {
      const a = left.get(siteId)!;
      const b = right.get(siteId);
      if (!b || a.kind !== b.kind || a.branches.size !== b.branches.size) return undefined;
      const kind = a.kind;
      let lineage = ancestors;
      if (a.name !== b.name) {
        const change = {
          siteId,
          kind,
          branchPath: path,
          sourceArgument: a.name,
          targetArgument: b.name,
          sourceLocation: a.location,
          targetLocation: b.location,
        };
        changes.push(change);
        siblings.push(change);
        for (const parent of ancestors) {
          if (parent.sourceArgument === b.name && parent.targetArgument === a.name)
            pair(parent, change);
        }
        lineage = [...ancestors, change];
      }

      // Across different branches, only compare the same explicit role of
      // this particular enclosing selector. Never pool names message-wide.
      const roles = new Map<string, BindingChange[]>();
      for (const selector of [...a.branches.keys()].sort()) {
        const branch = b.branches.get(selector);
        if (!branch) return undefined;
        const children = matchScope(
          a.branches.get(selector)!,
          branch,
          [...path, { siteId, kind, selector }],
          lineage,
        );
        if (!children) return undefined;
        for (const child of children) {
          // A swap already established inside a branch stays local to it.
          if (partners.has(child)) continue;
          const role = roles.get(child.siteId) ?? [];
          role.push(child);
          roles.set(child.siteId, role);
        }
      }
      for (const role of roles.values()) matchGroup(role);
    }
    matchGroup(siblings);
    return siblings;
  }

  if (!matchScope(source.sites, target.sites, [], []))
    return inconclusive('uncertain-comparison', 'unmatched-structure');
  if (ambiguous) return inconclusive('uncertain-comparison', 'ambiguous-exchange');

  const diagnostics: IcuSelectorArgumentSwapDiagnostic[] = [];
  for (const change of changes) {
    const partner = partners.get(change);
    if (!partner) continue;
    partners.delete(partner);
    if (diagnostics.length >= limits.maxDiagnostics) throw new Error('resource limit');
    diagnostics.push({ ...provenance, code: 'selector-argument-swap', sites: [change, partner] });
  }
  return { ...metadata, status: 'checked', diagnostics };
}
