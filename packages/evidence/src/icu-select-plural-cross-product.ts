/** Offline comparison of explicitly paired nested ICU select/plural paths. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsArgument,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_SELECT_PLURAL_CROSS_PRODUCT_VERSION = '1.0.0';
export const ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS = FORMATJS_PARITY_LIMITS;

export interface IcuSelectPluralRequirement {
  readonly messageId: string;
  /** Branch-qualified, caller-normalized path to the paired select. */
  readonly selectorPath: readonly string[];
  readonly selectArgument: string;
  readonly pluralArgument: string;
  /** Source category to the target categories that represent it. */
  readonly categoryMap: Readonly<Record<string, readonly string[]>>;
}

export interface IcuSelectPluralCrossProductInput {
  readonly targetLocale: string;
  readonly source: readonly FormatJsMessageObservation[];
  readonly target: readonly FormatJsMessageObservation[];
  readonly requirements: readonly IcuSelectPluralRequirement[];
}

export interface IcuSelectPluralCrossProductDiagnostic {
  readonly code: 'missing-combination' | 'syntax-unavailable' | 'unsupported-syntax';
  readonly messageId: string;
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly selectorPath: readonly string[];
  readonly selectSelector?: string;
  readonly pluralSelector?: string;
  readonly reason?: string;
}

export interface IcuSelectPluralCrossProductResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuSelectPluralCrossProductDiagnostic[];
}

const exact = /^=\d+(?:\.\d+)?$/;
const categories = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const pathKey = (path: readonly string[]) => JSON.stringify(path);

function collect(
  args: readonly FormatJsArgument[],
  path: readonly string[],
  selectName: string,
  pluralName: string,
  out: Set<string>,
): void {
  for (const arg of args) {
    if (arg.kind === 'select' && arg.name === selectName && pathKey(path) === pathKey([])) {
      for (const selected of arg.branches ?? []) {
        const findPlural = (
          nested: readonly FormatJsArgument[],
          nestedPath: readonly string[],
        ): void => {
          for (const child of nested) {
            if (
              (child.kind === 'plural' || child.kind === 'selectordinal') &&
              child.name === pluralName
            ) {
              for (const category of child.branches ?? [])
                out.add(JSON.stringify([selected.selector, category.selector]));
            }
            for (const branch of child.branches ?? [])
              findPlural(branch.arguments, [
                ...nestedPath,
                `${child.kind}:${child.name}=${branch.selector}`,
              ]);
          }
        };
        findPlural(selected.arguments, []);
      }
    }
    for (const branch of arg.branches ?? []) {
      const next = [...path, `${arg.kind}:${arg.name}=${branch.selector}`];
      collect(branch.arguments, next, selectName, pluralName, out);
    }
  }
}

function inventory(raw: unknown): Map<string, FormatJsMessageObservation> {
  if (
    !Array.isArray(raw) ||
    raw.length > ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS.maxMessagesPerInventory
  )
    throw new Error('resource limit');
  const result = new Map<string, FormatJsMessageObservation>();
  const seen = new Set<object>();
  let nodes = 0;
  const walk = (args: unknown, depth: number): void => {
    if (
      !Array.isArray(args) ||
      args.length > ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS.maxArgumentsPerNode
    )
      throw new Error('invalid input');
    if (depth > ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS.maxNestingDepth)
      throw new Error('resource limit');
    for (const arg of args) {
      if (
        !arg ||
        typeof arg !== 'object' ||
        seen.has(arg) ||
        ++nodes > ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS.maxNodesPerInventory
      )
        throw new Error('invalid input');
      seen.add(arg);
      if (
        typeof arg.name !== 'string' ||
        arg.name.length > ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS.maxArgumentNameLength ||
        typeof arg.kind !== 'string'
      )
        throw new Error('invalid input');
      if (arg.branches !== undefined) {
        if (
          !Array.isArray(arg.branches) ||
          arg.branches.length > ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS.maxBranchesPerArgument
        )
          throw new Error('resource limit');
        const selectors = new Set<string>();
        for (const branch of arg.branches) {
          if (
            !branch ||
            typeof branch !== 'object' ||
            seen.has(branch) ||
            typeof branch.selector !== 'string' ||
            branch.selector.length > ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS.maxSelectorLength ||
            selectors.has(branch.selector)
          )
            throw new Error('invalid input');
          seen.add(branch);
          selectors.add(branch.selector);
          walk(branch.arguments, depth + 1);
        }
      }
    }
  };
  for (const item of raw) {
    if (
      !item ||
      typeof item !== 'object' ||
      seen.has(item) ||
      typeof item.id !== 'string' ||
      result.has(item.id)
    )
      throw new Error('invalid input');
    seen.add(item);
    if (item.status === 'parsed') walk(item.arguments, 0);
    else if (item.status !== 'unavailable' && item.status !== 'unsupported')
      throw new Error('invalid input');
    result.set(item.id, item);
  }
  return result;
}

export function compareIcuSelectPluralCrossProduct(
  input: IcuSelectPluralCrossProductInput,
): IcuSelectPluralCrossProductResult {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.targetLocale !== 'string' ||
    !Array.isArray(input.requirements)
  )
    throw new Error('invalid input');
  const source = inventory(input.source);
  const target = inventory(input.target);
  const diagnostics: IcuSelectPluralCrossProductDiagnostic[] = [];
  let inconclusive = false;
  const append = (diagnostic: IcuSelectPluralCrossProductDiagnostic): void => {
    if (diagnostics.length >= ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  for (const requirement of input.requirements) {
    if (
      !requirement ||
      typeof requirement.messageId !== 'string' ||
      !Array.isArray(requirement.selectorPath) ||
      requirement.selectorPath.length > ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS.maxNestingDepth ||
      typeof requirement.selectArgument !== 'string' ||
      requirement.selectArgument.length >
        ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS.maxArgumentNameLength ||
      typeof requirement.pluralArgument !== 'string' ||
      requirement.pluralArgument.length >
        ICU_SELECT_PLURAL_CROSS_PRODUCT_LIMITS.maxArgumentNameLength ||
      !requirement.categoryMap ||
      typeof requirement.categoryMap !== 'object'
    )
      throw new Error('invalid input');
    const left = source.get(requirement.messageId);
    const right = target.get(requirement.messageId);
    if (!left || !right) continue;
    if (left.status !== 'parsed' || right.status !== 'parsed') {
      inconclusive = true;
      append({
        code:
          left.status === 'unavailable' || right.status === 'unavailable'
            ? 'syntax-unavailable'
            : 'unsupported-syntax',
        messageId: requirement.messageId,
        sourceLocation: left.location,
        targetLocation: right.location,
        selectorPath: requirement.selectorPath,
        reason: 'parse-unavailable-or-unsupported',
      });
      continue;
    }
    const a = new Set<string>();
    const b = new Set<string>();
    const pickAtPath = (
      args: readonly FormatJsArgument[],
      path: readonly string[],
      out: Set<string>,
    ) => {
      if (path.length === 0)
        collect(args, [], requirement.selectArgument, requirement.pluralArgument, out);
      else
        for (const arg of args)
          for (const branch of arg.branches ?? []) {
            const component = `${arg.kind}:${arg.name}=${branch.selector}`;
            if (component === path[0]) pickAtPath(branch.arguments, path.slice(1), out);
          }
    };
    pickAtPath(left.arguments ?? [], requirement.selectorPath, a);
    pickAtPath(right.arguments ?? [], requirement.selectorPath, b);
    if (a.size === 0 || b.size === 0) {
      inconclusive = true;
      append({
        code: 'unsupported-syntax',
        messageId: requirement.messageId,
        sourceLocation: left.location,
        targetLocation: right.location,
        selectorPath: requirement.selectorPath,
        reason: 'paired-select-or-plural-not-found',
      });
      continue;
    }
    const map = requirement.categoryMap;
    const expected = new Set<string>();
    for (const raw of a) {
      const [selectSelector, pluralSelector] = JSON.parse(raw) as [string, string];
      if (exact.test(pluralSelector)) {
        expected.add(JSON.stringify([selectSelector, pluralSelector]));
        continue;
      }
      if (
        !categories.has(pluralSelector) ||
        !Array.isArray(map[pluralSelector]) ||
        map[pluralSelector]!.length === 0
      )
        throw new Error('unresolved category mapping');
      if (pluralSelector === 'other') expected.add(JSON.stringify([selectSelector, 'other']));
      for (const targetCategory of map[pluralSelector]!) {
        if (!categories.has(targetCategory)) throw new Error('invalid input');
        expected.add(JSON.stringify([selectSelector, targetCategory]));
      }
    }
    for (const raw of [...expected].sort(cmp))
      if (!b.has(raw)) {
        const [selectSelector, pluralSelector] = JSON.parse(raw) as [string, string];
        append({
          code: 'missing-combination',
          messageId: requirement.messageId,
          sourceLocation: left.location,
          targetLocation: right.location,
          selectorPath: requirement.selectorPath,
          selectSelector,
          pluralSelector,
        });
      }
  }
  diagnostics.sort((x, y) =>
    cmp(
      JSON.stringify([
        x.messageId,
        x.selectorPath,
        x.selectSelector ?? '',
        x.pluralSelector ?? '',
        x.code,
      ]),
      JSON.stringify([
        y.messageId,
        y.selectorPath,
        y.selectSelector ?? '',
        y.pluralSelector ?? '',
        y.code,
      ]),
    ),
  );
  return {
    targetLocale: input.targetLocale,
    validatorVersion: ICU_SELECT_PLURAL_CROSS_PRODUCT_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
