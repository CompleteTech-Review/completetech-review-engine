/** Offline comparison of formatting exchanged between matched ICU select branches. */
import {
  compareFormatJsPlaceholders,
  FORMATJS_PARITY_LIMITS as limits,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';
import type {
  IcuFormatStyleArgument,
  IcuFormatStyleKind,
  IcuFormatStyleMetadata,
  IcuFormatStyleObservation,
  IcuFormatStyleParityInput,
} from './icu-format-style-parity.js';

// Keep one stable explanation per inconclusive message, regardless of traversal order.
const ISSUE_PRIORITY = [
  'missing-message',
  'missing-source-message',
  'unknown-message',
  'syntax-unavailable',
  'unsupported-syntax',
  'format-metadata-unavailable',
  'uncertain-comparison',
] as const;
type Issue = (typeof ISSUE_PRIORITY)[number];

export interface IcuBranchFormatStyleDriftDiagnostic {
  readonly code: Issue | 'branch-format-style-drift';
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly selectorPath?: readonly string[];
  readonly argument?: string;
  readonly argumentKind?: IcuFormatStyleKind;
  readonly sourceStyle?: string;
  readonly targetStyle?: string;
  readonly sourceSkeleton?: string;
  readonly targetSkeleton?: string;
  readonly sourceDefault?: boolean;
  readonly targetDefault?: boolean;
}

export interface IcuBranchFormatStyleDriftResult {
  readonly validatorVersion: string;
  readonly targetLocale: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuBranchFormatStyleDriftDiagnostic[];
}

interface Format {
  readonly style?: string;
  readonly skeleton?: string;
}

type Counts = Map<string, number>;

interface Group {
  readonly argument: string;
  readonly argumentKind: IcuFormatStyleKind;
  readonly counts: Counts;
}

interface Scope {
  readonly children: Map<string, Scope>;
  readonly groups: Map<string, Group>;
}

function createScope(): Scope {
  return { children: new Map(), groups: new Map() };
}

// Positive counts are source occurrences, negative counts are target occurrences.
function adjust(counts: Counts, key: string, amount: number): void {
  const count = (counts.get(key) ?? 0) + amount;
  if (count === 0) counts.delete(key);
  else counts.set(key, count);
}

function normalize(
  metadata: IcuFormatStyleMetadata | undefined,
  count: (s: string) => void,
): Format | undefined {
  if (metadata === undefined) return {};
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))
    throw new Error('invalid input');
  const proto = Object.getPrototypeOf(metadata);
  if (proto !== Object.prototype && proto !== null) throw new Error('invalid input');
  const text = (value: string, max: number) => {
    if (typeof value !== 'string') throw new Error('invalid input');
    if (value.length > max) throw new Error('resource limit');
    count(value);
    return value.trim().replace(/\s+/g, ' ');
  };
  if (metadata.status === 'unavailable') {
    if (metadata.reason !== undefined) text(metadata.reason, limits.maxReasonLength);
    return undefined;
  }
  if (metadata.status !== 'available') throw new Error('invalid input');
  const { style, skeleton } = metadata;
  if (style === undefined && skeleton === undefined) throw new Error('invalid input');
  return {
    ...(style !== undefined ? { style: text(style, limits.maxSelectorLength) } : {}),
    ...(skeleton !== undefined
      ? { skeleton: text(skeleton, limits.maxSelectorLength).replace(/^::\s*/, '') }
      : {}),
  };
}

interface Comparison {
  readonly root: Scope;
  readonly totals: Counts;
  readonly issues: Set<Issue>;
}

function recordFormat(
  comparison: Comparison,
  parent: Scope | undefined,
  name: string,
  kind: IcuFormatStyleKind,
  format: Format,
  side: 1 | -1,
): void {
  adjust(comparison.totals, JSON.stringify([name, kind, format]), side);
  if (!parent || parent === comparison.root) return;
  const key = JSON.stringify([name, kind]);
  let group = parent.groups.get(key);
  if (!group) {
    group = { argument: name, argumentKind: kind, counts: new Map() };
    parent.groups.set(key, group);
  }
  adjust(group.counts, JSON.stringify(format), side);
}

// Placeholder parity has already bounded and validated the observation trees.
// Include raw formatting metadata in the same per-inventory character budget.
function collect(
  items: readonly IcuFormatStyleObservation[],
  comparisons: Map<string, Comparison>,
  side: 1 | -1,
): void {
  let characters = 0;
  const count = (text: string) => {
    characters += text.length;
    if (characters > limits.maxTotalCharacters) throw new Error('resource limit');
  };
  for (const item of items) {
    count(item.id);
    count(item.location.file);
    if (item.reason !== undefined) count(item.reason);
    const comparison = comparisons.get(item.id);
    const walk = (args: readonly IcuFormatStyleArgument[], parent: Scope | undefined) => {
      const selects = new Set<string>();
      for (const { name, kind, formatting, branches } of args) {
        count(name);
        count(kind);
        if (kind === 'date' || kind === 'time' || kind === 'number') {
          const format = normalize(formatting, count);
          if (!format) comparison?.issues.add('format-metadata-unavailable');
          else if (comparison) recordFormat(comparison, parent, name, kind, format, side);
        } else if (formatting !== undefined) throw new Error('invalid input');

        if (!branches?.length) {
          if (kind === 'select' || kind === 'plural' || kind === 'selectordinal')
            comparison?.issues.add('unsupported-syntax');
          continue;
        }
        if (kind === 'select' && parent) {
          if (selects.has(name)) comparison?.issues.add('uncertain-comparison');
          selects.add(name);
        }
        const labels = new Set<string>();
        for (const branch of branches) {
          count(branch.selector);
          let child: Scope | undefined;
          // Plural and ordinal subtrees contribute to totals only.
          if (kind === 'select' && parent) {
            if (labels.has(branch.selector)) comparison?.issues.add('uncertain-comparison');
            labels.add(branch.selector);
            const key = JSON.stringify([name, branch.selector]);
            child = parent.children.get(key) ?? createScope();
            parent.children.set(key, child);
          }
          walk(branch.arguments, child);
        }
      }
    };
    if (item.arguments) walk(item.arguments, comparison?.root);
  }
}

function matchedChanges(root: Scope) {
  const candidates: {
    group: Group;
    selectorPath: readonly string[];
    source: Format[];
    target: Format[];
    balance: Counts;
  }[] = [];
  const balances = new Map<string, Counts>();
  const visit = (current: Scope, selectorPath: readonly string[]) => {
    for (const key of [...current.groups.keys()].sort()) {
      const group = current.groups.get(key)!;
      if (!group.counts.size) continue;
      const source: Format[] = [];
      const target: Format[] = [];
      for (const value of [...group.counts.keys()].sort()) {
        const delta = group.counts.get(value)!;
        const format = JSON.parse(value) as Format;
        const unmatched = delta > 0 ? source : target;
        for (let i = 0; i < Math.abs(delta); i++) unmatched.push(format);
      }
      if (!source.length || !target.length) continue;
      // Require the exchange to balance among retained branch uses of this
      // argument. A root use or a one-sided branch cannot supply its counterpart.
      const balance = balances.get(key) ?? new Map<string, number>();
      balances.set(key, balance);
      for (const [value, delta] of group.counts) adjust(balance, value, delta);
      candidates.push({ group, selectorPath, source, target, balance });
    }
    for (const key of [...current.children.keys()].sort()) {
      visit(current.children.get(key)!, [...selectorPath, ...(JSON.parse(key) as string[])]);
    }
  };
  visit(root, []);
  return candidates.filter((candidate) => !candidate.balance.size);
}

function location({ file, line, column }: FormatJsSourceLocation): FormatJsSourceLocation {
  return column === undefined ? { file, line } : { file, line, column };
}

/** Compares required messages in already decoded FormatJS inventories. */
export function compareIcuBranchFormatStyleDrift(
  input: IcuFormatStyleParityInput,
): IcuBranchFormatStyleDriftResult {
  const parity = compareFormatJsPlaceholders(input);
  const comparisons = new Map<string, Comparison>();
  for (const id of [...input.requiredMessageIds].sort()) {
    comparisons.set(id, { root: createScope(), totals: new Map(), issues: new Set() });
  }
  for (const { messageId, code } of parity.diagnostics) {
    const changed =
      code === 'added-argument' || code === 'missing-argument' || code === 'argument-kind-changed';
    comparisons.get(messageId)!.issues.add(changed ? 'uncertain-comparison' : code);
  }
  collect(input.source, comparisons, 1);
  collect(input.target, comparisons, -1);
  const sources = new Map(input.source.map((item) => [item.id, item]));
  const targets = new Map(input.target.map((item) => [item.id, item]));
  const diagnostics: IcuBranchFormatStyleDriftDiagnostic[] = [];
  const add = (diagnostic: IcuBranchFormatStyleDriftDiagnostic) => {
    if (diagnostics.length >= limits.maxDiagnostics) throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  let status: IcuBranchFormatStyleDriftResult['status'] = 'checked';
  for (const [messageId, { root, totals, issues }] of comparisons) {
    const source = sources.get(messageId);
    const target = targets.get(messageId);
    const base = {
      messageId,
      ...(source && { sourceLocation: location(source.location) }),
      ...(target && { targetLocation: location(target.location) }),
    };
    if (totals.size) issues.add('uncertain-comparison');
    const issue = ISSUE_PRIORITY.find((code) => issues.has(code));
    if (issue) {
      status = 'inconclusive';
      add({ ...base, code: issue });
      continue;
    }
    for (const change of matchedChanges(root)) {
      const { group, selectorPath } = change;
      for (let i = 0; i < Math.min(change.source.length, change.target.length); i++) {
        const from = change.source[i]!;
        const to = change.target[i]!;
        add({
          ...base,
          code: 'branch-format-style-drift',
          selectorPath,
          argument: group.argument,
          argumentKind: group.argumentKind,
          sourceDefault: from.style === undefined && from.skeleton === undefined,
          targetDefault: to.style === undefined && to.skeleton === undefined,
          ...(from.style !== undefined && { sourceStyle: from.style }),
          ...(to.style !== undefined && { targetStyle: to.style }),
          ...(from.skeleton !== undefined && { sourceSkeleton: from.skeleton }),
          ...(to.skeleton !== undefined && { targetSkeleton: to.skeleton }),
        });
      }
    }
  }
  return {
    targetLocale: parity.targetLocale,
    validatorVersion: '1.0.0',
    evidenceLevel: 'static_tool',
    status,
    diagnostics,
  };
}
