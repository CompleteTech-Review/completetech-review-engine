/** Compare one equal-precedence CSS declaration block across two revisions. */
import {
  checkBrowserSupport,
  type BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserTarget,
  type FeatureUsage,
  type SupportEntry,
} from './browser-support-check.js';

export const BROWSER_PREFIX_DECLARATION_ORDER_VERSION = '1.0.0';

interface Variant {
  readonly feature: string;
  readonly syntax: string;
}

export interface BrowserDeclaration extends FeatureUsage, Variant {
  readonly property: string;
}

export interface BrowserPrefixDeclarationOrderInput {
  readonly property: string;
  readonly intended: Variant;
  readonly before: readonly BrowserDeclaration[];
  readonly after: readonly BrowserDeclaration[];
  readonly targets: readonly BrowserTarget[];
  readonly table?:
    | {
        readonly revision?: string;
        readonly entries: readonly (SupportEntry & Variant)[];
      }
    | undefined;
  readonly expectedTableRevision?: string;
}

interface DeclarationDiagnostic extends BrowserDeclaration {
  readonly index: number;
  readonly status: BrowserSupportDiagnostic['status'];
  readonly reason: BrowserSupportDiagnostic['reason'] | 'table-revision-mismatch';
  readonly flags: readonly string[];
}

interface Selection {
  readonly status: 'intended' | 'alternative' | 'uncertain' | 'absent' | 'unsupported';
  readonly winner: DeclarationDiagnostic | null;
  readonly diagnostics: readonly DeclarationDiagnostic[];
}

interface TargetComparison {
  readonly target: BrowserTarget | null;
  readonly before: Selection;
  readonly after: Selection;
  readonly change: 'new-loss' | 'no-new-loss' | 'no-winner' | 'indeterminate';
}

export interface BrowserPrefixDeclarationOrderResult {
  readonly property: string;
  readonly intended: Variant;
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_PREFIX_DECLARATION_ORDER_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly results: readonly TargetComparison[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value: unknown): boolean {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validateVariant(value: Variant): void {
  if (
    !isObject(value) ||
    !identifier(value.feature) ||
    typeof value.syntax !== 'string' ||
    !/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/.test(value.syntax)
  )
    invalid();
}

function select(diagnostics: DeclarationDiagnostic[], intended: Variant): Selection {
  // Only a known rejection lets an earlier declaration decide the result.
  const last = diagnostics.findLast((d) => d.status !== 'unsupported');
  if (!last)
    return {
      status: diagnostics.length ? 'unsupported' : 'absent',
      winner: null,
      diagnostics,
    };
  if (last.status !== 'supported') return { status: 'uncertain', winner: null, diagnostics };
  const matches = last.feature === intended.feature && last.syntax === intended.syntax;
  return { status: matches ? 'intended' : 'alternative', winner: last, diagnostics };
}

function classify(before: Selection, after: Selection): TargetComparison['change'] {
  if (before.status === 'uncertain' || after.status === 'uncertain') return 'indeterminate';
  if (!before.winner || !after.winner) return 'no-winner';
  return before.status === 'intended' && after.status === 'alternative'
    ? 'new-loss'
    : 'no-new-loss';
}

function checkDeclarations(
  declarations: readonly BrowserDeclaration[],
  { targets, table }: BrowserPrefixDeclarationOrderInput,
) {
  if (
    table !== undefined &&
    (!isObject(table) || !Array.isArray(table.entries) || table.entries.length > 1000)
  )
    invalid();

  // The shared checker keys rows by feature. Intern exact pairs so distinct
  // syntaxes stay independent even at the identifier length limit.
  const ids = new Map<string, string>();
  function featureId(variant: Variant): string {
    validateVariant(variant);
    const key = JSON.stringify([variant.feature, variant.syntax]);
    const id = ids.get(key) ?? String(ids.size);
    ids.set(key, id);
    return id;
  }

  const usages = declarations.map((declaration) => {
    if (!isObject(declaration) || !identifier(declaration.property)) invalid();
    return { feature: featureId(declaration), source: declaration.source };
  });
  if (table === undefined) return checkBrowserSupport({ usages, targets });

  const entries = table.entries.map((entry): SupportEntry => {
    const feature = featureId(entry);
    const { browser, version, support, flags } = entry;
    return { feature, browser, version, support, ...(flags === undefined ? {} : { flags }) };
  });
  const { revision } = table;
  return checkBrowserSupport({
    usages,
    targets,
    table: revision === undefined ? { entries } : { revision, entries },
  });
}

export function compareBrowserPrefixDeclarationOrder(
  input: BrowserPrefixDeclarationOrderInput,
): BrowserPrefixDeclarationOrderResult {
  if (
    !isObject(input) ||
    !identifier(input.property) ||
    !Array.isArray(input.before) ||
    !Array.isArray(input.after) ||
    input.before.length + input.after.length > 1000 ||
    (input.expectedTableRevision !== undefined && !identifier(input.expectedTableRevision))
  )
    invalid();
  validateVariant(input.intended);
  const { before, after, targets, property } = input;
  const declarations = [...before, ...after];
  const checked = checkDeclarations(declarations, input);
  const { tableRevision } = checked.provenance;
  const mismatch =
    input.expectedTableRevision !== undefined &&
    tableRevision !== null &&
    tableRevision !== input.expectedTableRevision;
  const intended = { feature: input.intended.feature, syntax: input.intended.syntax };
  const results: TargetComparison[] = [];
  const seen = new Set<string>();
  const stride = Math.max(1, targets.length);
  for (const [column, target] of (targets.length ? targets : [null]).entries()) {
    const key = JSON.stringify([target?.browser, target?.version]);
    if (seen.has(key)) continue;
    seen.add(key);

    const stale = mismatch && target !== null;
    const base: DeclarationDiagnostic[] = [];
    const head: DeclarationDiagnostic[] = [];
    for (const [row, declaration] of declarations.entries()) {
      if (declaration.property !== property) continue;
      // checkBrowserSupport emits usage-major diagnostics in input order.
      const diagnostic = checked.diagnostics[row * stride + column]!;
      const inBase = row < before.length;
      (inBase ? base : head).push({
        index: inBase ? row : row - before.length,
        property,
        feature: declaration.feature,
        syntax: declaration.syntax,
        source: diagnostic.source,
        status: stale ? 'unknown' : diagnostic.status,
        reason: stale ? 'table-revision-mismatch' : diagnostic.reason,
        flags: diagnostic.flags,
      });
    }
    const previous = select(base, intended);
    const current = select(head, intended);
    results.push({
      target: target && { browser: target.browser, version: target.version },
      before: previous,
      after: current,
      change: classify(previous, current),
    });
  }
  results.sort((a, b) => {
    const left = a.target;
    const right = b.target;
    if (!left || !right) return 0;
    if (left.browser !== right.browser) return left.browser < right.browser ? -1 : 1;
    return left.version === right.version ? 0 : left.version < right.version ? -1 : 1;
  });
  return {
    property,
    intended,
    provenance: {
      validatorVersion: BROWSER_PREFIX_DECLARATION_ORDER_VERSION,
      checkVersion: checked.provenance.validatorVersion,
      tableRevision,
      evidenceLevel: 'static_tool',
    },
    results,
  };
}
