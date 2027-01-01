/** Offline comparison of explicit currency bindings in caller-decoded ICU number skeletons. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsObservationStatus,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const ICU_SKELETON_CURRENCY_BINDING_VERSION = '1.0.0';

export const ICU_SKELETON_CURRENCY_BINDING_LIMITS = {
  maxMessagesPerInventory: FORMATJS_PARITY_LIMITS.maxMessagesPerInventory,
  maxRequiredMessageIds: FORMATJS_PARITY_LIMITS.maxRequiredMessageIds,
  maxCallSites: FORMATJS_PARITY_LIMITS.maxMessagesPerInventory,
  maxMessageIdLength: FORMATJS_PARITY_LIMITS.maxMessageIdLength,
  maxLocaleLength: FORMATJS_PARITY_LIMITS.maxLocaleLength,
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

export type IcuCurrencyDisplayWidth = 'narrow' | 'short' | 'full-name' | 'iso-code' | 'hidden';

export type IcuSkeletonCurrencyMetadata =
  | { readonly status: 'unavailable'; readonly reason?: string }
  | { readonly status: 'available'; readonly style?: string; readonly skeleton?: string };

export interface IcuSkeletonCurrencyArgument {
  readonly name: string;
  readonly kind:
    'number' | 'date' | 'time' | 'argument' | 'plural' | 'select' | 'selectordinal' | string;
  /** Omitted means default formatting. Unavailable means the parser did not expose metadata. */
  readonly formatting?: IcuSkeletonCurrencyMetadata;
  readonly branches?: readonly IcuSkeletonCurrencyBranch[];
}

export interface IcuSkeletonCurrencyBranch {
  readonly selector: string;
  readonly arguments: readonly IcuSkeletonCurrencyArgument[];
}

export interface IcuSkeletonCurrencyObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly arguments?: readonly IcuSkeletonCurrencyArgument[];
  readonly reason?: string;
}

export type IcuCurrencyRequirement =
  | { readonly status: 'fixed'; readonly currency: string }
  | { readonly status: 'dynamic'; readonly reason?: string }
  | { readonly status: 'unavailable'; readonly reason?: string };

export interface IcuCurrencyCallSite {
  readonly id: string;
  readonly messageId: string;
  readonly argument: string;
  /** Alternating enclosing argument names and selectors; empty for top-level. */
  readonly path: readonly string[];
  readonly location: FormatJsSourceLocation;
  readonly requirement: IcuCurrencyRequirement;
}

export interface IcuSkeletonCurrencyBindingInput {
  readonly targetLocale: string;
  readonly source: readonly IcuSkeletonCurrencyObservation[];
  readonly target: readonly IcuSkeletonCurrencyObservation[];
  readonly callSites: readonly IcuCurrencyCallSite[];
  readonly requiredMessageIds: readonly string[];
  readonly sourceComplete: boolean;
  readonly targetComplete: boolean;
}

export type IcuSkeletonCurrencyDiagnosticCode =
  | 'missing-message'
  | 'missing-source-message'
  | 'unknown-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'format-metadata-unavailable'
  | 'call-site-currency-unavailable'
  | 'dynamic-currency'
  | 'unsupported-style'
  | 'unsupported-skeleton'
  | 'contradictory-call-site-requirements'
  | 'currency-binding-mismatch';

export interface IcuSkeletonCurrencyDiagnostic {
  readonly code: IcuSkeletonCurrencyDiagnosticCode;
  readonly messageId: string;
  readonly side?: 'source' | 'target';
  readonly argument?: string;
  readonly path?: readonly string[];
  readonly sourceLocation?: FormatJsSourceLocation;
  readonly targetLocation?: FormatJsSourceLocation;
  readonly callSiteId?: string;
  readonly callSiteLocation?: FormatJsSourceLocation;
  readonly callSiteIds?: readonly string[];
  readonly callSiteLocations?: readonly FormatJsSourceLocation[];
  readonly boundCurrency?: string;
  readonly requiredCurrency?: string;
  readonly requiredCurrencies?: readonly string[];
  readonly style?: string;
  readonly skeleton?: string;
  readonly displayWidth?: IcuCurrencyDisplayWidth;
  readonly reason?: string;
}

export interface IcuSkeletonCurrencyBindingResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuSkeletonCurrencyDiagnostic[];
}

type ParsedCurrencyBinding =
  | {
      readonly status: 'bound';
      readonly currency: string;
      readonly skeleton: string;
      readonly displayWidth?: IcuCurrencyDisplayWidth;
    }
  | {
      readonly status: 'dynamic';
      readonly style?: string;
      readonly skeleton?: string;
      readonly reason: string;
    }
  | {
      readonly status: 'unsupported-style';
      readonly style?: string;
      readonly skeleton?: string;
      readonly reason: string;
    }
  | { readonly status: 'unsupported-skeleton'; readonly skeleton: string; readonly reason: string }
  | { readonly status: 'unavailable'; readonly reason?: string };

interface RetainedNumberFormat {
  readonly key: string;
  readonly name: string;
  readonly path: readonly string[];
  readonly binding: ParsedCurrencyBinding;
  readonly sortKey: string;
}

interface NormalizedObservation {
  readonly id: string;
  readonly location: FormatJsSourceLocation;
  readonly status: FormatJsObservationStatus;
  readonly reason?: string;
  readonly unsupportedReason?: string;
  readonly numbers: Map<string, RetainedNumberFormat[]>;
}

interface NormalizedCallSite {
  readonly id: string;
  readonly messageId: string;
  readonly argument: string;
  readonly path: readonly string[];
  readonly bindingKey: string;
  readonly location: FormatJsSourceLocation;
  readonly requirement: IcuCurrencyRequirement;
}

const BRANCHING_KINDS = new Set<string>(['plural', 'select', 'selectordinal']);
const SUPPORTED_KINDS = new Set<string>(['argument', 'number', 'date', 'time', ...BRANCHING_KINDS]);
const ISO_CURRENCY_PATTERN = /^[A-Za-z]{3}$/;
const DISPLAY_WIDTH_TOKENS = new Map<string, IcuCurrencyDisplayWidth>([
  ['unit-width-narrow', 'narrow'],
  ['unit-width-short', 'short'],
  ['unit-width-full-name', 'full-name'],
  ['unit-width-iso-code', 'iso-code'],
  ['unit-width-hidden', 'hidden'],
]);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const bindingKey = (name: string, path: readonly string[]) => JSON.stringify([name, path]);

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

function str(value: unknown, max: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max)
    throw new Error(typeof value === 'string' ? 'resource limit' : 'invalid input');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

function normalizeCurrencyCode(raw: unknown): string {
  const code = str(raw, ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxSelectorLength).trim();
  if (!ISO_CURRENCY_PATTERN.test(code)) throw new Error('invalid input');
  return code.toUpperCase();
}

function normalizeBranchPath(raw: unknown, countText: (s: string) => void): readonly string[] {
  dense(raw);
  if (raw.length % 2 !== 0) throw new Error('invalid input');
  if (raw.length / 2 > ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxNestingDepth)
    throw new Error('resource limit');
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 2) {
    const argName = str(raw[i], ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxArgumentNameLength).trim();
    const selector = str(raw[i + 1], ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxSelectorLength, true)
      .trim()
      .replace(/\s+/g, ' ');
    countText(argName);
    countText(selector);
    out.push(argName, selector);
  }
  return out;
}

function location(value: unknown, seen: Set<object>): FormatJsSourceLocation {
  if (!plain(value) || seen.has(value)) throw new Error('invalid input');
  seen.add(value);
  const file = str(value.file, ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxFilePathLength);
  if (!Number.isSafeInteger(value.line) || (value.line as number) < 1)
    throw new Error('invalid input');
  if (
    value.column !== undefined &&
    (!Number.isSafeInteger(value.column) || (value.column as number) < 1)
  )
    throw new Error('invalid input');
  return value.column === undefined
    ? { file, line: value.line as number }
    : { file, line: value.line as number, column: value.column as number };
}

function parseSkeletonBinding(skeleton: string, style?: string): ParsedCurrencyBinding {
  const tokens = skeleton.length > 0 ? skeleton.split(' ') : [];
  const currencies = new Set<string>();
  let displayWidth: IcuCurrencyDisplayWidth | undefined;
  let invalidCurrencyToken = false;

  for (const token of tokens) {
    const width = DISPLAY_WIDTH_TOKENS.get(token);
    if (width !== undefined) {
      displayWidth = width;
      continue;
    }
    if (token === 'currency' || token.startsWith('currency/')) {
      const code = token.startsWith('currency/') ? token.slice('currency/'.length) : '';
      if (!ISO_CURRENCY_PATTERN.test(code)) {
        invalidCurrencyToken = true;
      } else {
        currencies.add(code.toUpperCase());
      }
    }
  }

  if (invalidCurrencyToken) {
    return { status: 'unsupported-skeleton', skeleton, reason: 'invalid-currency-token' };
  }
  if (currencies.size > 1) {
    return { status: 'unsupported-skeleton', skeleton, reason: 'conflicting-currency-tokens' };
  }
  if (currencies.size === 1) {
    const currency = [...currencies][0]!;
    return {
      status: 'bound',
      currency,
      skeleton,
      ...(displayWidth !== undefined ? { displayWidth } : {}),
    };
  }
  if (style === 'currency') {
    return {
      status: 'dynamic',
      style,
      skeleton,
      reason: 'currency-style-without-explicit-skeleton-code',
    };
  }
  return {
    status: 'unsupported-style',
    ...(style !== undefined ? { style } : {}),
    skeleton,
    reason: 'non-currency-skeleton',
  };
}

function bindingSortKey(binding: ParsedCurrencyBinding): string {
  switch (binding.status) {
    case 'bound':
      return JSON.stringify([
        binding.status,
        binding.currency,
        binding.displayWidth ?? '',
        binding.skeleton,
      ]);
    case 'dynamic':
      return JSON.stringify([
        binding.status,
        binding.style ?? '',
        binding.skeleton ?? '',
        binding.reason,
      ]);
    case 'unsupported-style':
      return JSON.stringify([
        binding.status,
        binding.style ?? '',
        binding.skeleton ?? '',
        binding.reason,
      ]);
    case 'unsupported-skeleton':
      return JSON.stringify([binding.status, binding.skeleton, binding.reason]);
    case 'unavailable':
      return JSON.stringify([binding.status, binding.reason ?? '']);
  }
}

function pushNumberFormat(
  map: Map<string, RetainedNumberFormat[]>,
  entry: RetainedNumberFormat,
): void {
  const existing = map.get(entry.key);
  if (existing) existing.push(entry);
  else map.set(entry.key, [entry]);
}

function normalizeInventory(items: unknown, seen: Set<object>): Map<string, NormalizedObservation> {
  dense(items);
  if (items.length > ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxMessagesPerInventory)
    throw new Error('resource limit');
  let nodes = 0;
  let chars = 0;
  const count = () => {
    if (++nodes > ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxNodesPerInventory)
      throw new Error('resource limit');
  };
  const countText = (s: string) => {
    chars += s.length;
    if (chars > ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  const result = new Map<string, NormalizedObservation>();
  for (const raw of items) {
    count();
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    const id = str(raw.id, ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxMessageIdLength, true);
    countText(id);
    if (result.has(id)) throw new Error('duplicate message id');
    const loc = location(raw.location, seen);
    countText(loc.file);
    const status = raw.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported')
      throw new Error('invalid input');
    let reason: string | undefined;
    if (raw.reason !== undefined) {
      reason = str(raw.reason, ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxReasonLength, true);
      countText(reason);
    }
    let unsupportedReason: string | undefined;
    const numbers = new Map<string, RetainedNumberFormat[]>();
    if (status === 'parsed') {
      const walk = (args: unknown, path: readonly string[], depth: number): void => {
        dense(args);
        if (depth > ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxNestingDepth)
          throw new Error('resource limit');
        if (args.length > ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxArgumentsPerNode)
          throw new Error('resource limit');
        for (const item of args) {
          count();
          if (!plain(item) || seen.has(item)) throw new Error('invalid input');
          seen.add(item);
          const name = str(
            item.name,
            ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxArgumentNameLength,
            true,
          ).trim();
          const kind = str(
            item.kind,
            ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxArgumentNameLength,
            true,
          );
          countText(name);
          countText(kind);
          if (!SUPPORTED_KINDS.has(kind)) unsupportedReason ??= 'unsupported-argument-kind';
          if (item.formatting !== undefined) {
            if (kind !== 'number' && kind !== 'date' && kind !== 'time')
              throw new Error('invalid input');
            if (!plain(item.formatting) || seen.has(item.formatting))
              throw new Error('invalid input');
            seen.add(item.formatting);
            let parsedBinding: ParsedCurrencyBinding;
            if (item.formatting.status === 'unavailable') {
              const fmtReason =
                item.formatting.reason === undefined
                  ? undefined
                  : str(
                      item.formatting.reason,
                      ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxReasonLength,
                      true,
                    );
              if (fmtReason !== undefined) countText(fmtReason);
              parsedBinding = {
                status: 'unavailable',
                ...(fmtReason !== undefined ? { reason: fmtReason } : {}),
              };
            } else if (item.formatting.status === 'available') {
              const style =
                item.formatting.style === undefined
                  ? undefined
                  : str(
                      item.formatting.style,
                      ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxSelectorLength,
                      true,
                    )
                      .trim()
                      .replace(/\s+/g, ' ');
              const skeleton =
                item.formatting.skeleton === undefined
                  ? undefined
                  : str(
                      item.formatting.skeleton,
                      ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxSelectorLength,
                      true,
                    )
                      .trim()
                      .replace(/^::\s*/, '')
                      .replace(/\s+/g, ' ');
              if (style !== undefined) countText(style);
              if (skeleton !== undefined) countText(skeleton);
              if (style === undefined && skeleton === undefined) throw new Error('invalid input');
              if (skeleton !== undefined) {
                parsedBinding = parseSkeletonBinding(skeleton, style);
              } else if (style === 'currency') {
                parsedBinding = {
                  status: 'dynamic',
                  style,
                  reason: 'currency-style-without-explicit-skeleton-code',
                };
              } else {
                parsedBinding = {
                  status: 'unsupported-style',
                  ...(style !== undefined ? { style } : {}),
                  reason: 'non-currency-style',
                };
              }
            } else {
              throw new Error('invalid input');
            }
            if (kind === 'number') {
              const key = bindingKey(name, path);
              pushNumberFormat(numbers, {
                key,
                name,
                path: [...path],
                binding: parsedBinding,
                sortKey: bindingSortKey(parsedBinding),
              });
            }
          } else if (kind === 'number') {
            const key = bindingKey(name, path);
            const parsedBinding: ParsedCurrencyBinding = {
              status: 'unsupported-style',
              reason: 'default-number-format',
            };
            pushNumberFormat(numbers, {
              key,
              name,
              path: [...path],
              binding: parsedBinding,
              sortKey: bindingSortKey(parsedBinding),
            });
          }
          if (item.branches !== undefined) {
            dense(item.branches);
            if (item.branches.length > ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxBranchesPerArgument)
              throw new Error('resource limit');
            if (!BRANCHING_KINDS.has(kind) && item.branches.length > 0)
              unsupportedReason ??= 'unexpected-branches';
            for (const branch of item.branches) {
              count();
              if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);
              const selector = str(
                branch.selector,
                ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxSelectorLength,
                true,
              )
                .trim()
                .replace(/\s+/g, ' ');
              countText(selector);
              walk(branch.arguments, [...path, name, selector], depth + 1);
            }
          }
        }
      };
      walk(raw.arguments, [], 0);
    }
    for (const group of numbers.values()) {
      group.sort((a, b) => compare(a.sortKey, b.sortKey));
    }
    result.set(id, {
      id,
      location: loc,
      status,
      ...(reason !== undefined ? { reason } : {}),
      ...(unsupportedReason ? { unsupportedReason } : {}),
      numbers,
    });
  }
  return result;
}

function normalizeCallSites(
  rawSites: unknown,
  seen: Set<object>,
): Map<string, NormalizedCallSite[]> {
  dense(rawSites);
  if (rawSites.length > ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxCallSites)
    throw new Error('resource limit');
  let chars = 0;
  const countText = (s: string) => {
    chars += s.length;
    if (chars > ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };
  const seenIds = new Set<string>();
  const byMessage = new Map<string, NormalizedCallSite[]>();
  for (const raw of rawSites) {
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    const id = str(raw.id, ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxMessageIdLength);
    countText(id);
    if (seenIds.has(id)) throw new Error('duplicate call site id');
    seenIds.add(id);
    const messageId = str(
      raw.messageId,
      ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxMessageIdLength,
      true,
    );
    countText(messageId);
    const argument = str(
      raw.argument,
      ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxArgumentNameLength,
    ).trim();
    countText(argument);
    const path = normalizeBranchPath(raw.path, countText);
    const loc = location(raw.location, seen);
    countText(loc.file);
    if (!plain(raw.requirement) || seen.has(raw.requirement)) throw new Error('invalid input');
    seen.add(raw.requirement);
    let requirement: IcuCurrencyRequirement;
    if (raw.requirement.status === 'fixed') {
      const currency = normalizeCurrencyCode(raw.requirement.currency);
      countText(currency);
      requirement = { status: 'fixed', currency };
    } else if (raw.requirement.status === 'dynamic') {
      const reason =
        raw.requirement.reason === undefined
          ? undefined
          : str(raw.requirement.reason, ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxReasonLength, true);
      if (reason !== undefined) countText(reason);
      requirement = { status: 'dynamic', ...(reason !== undefined ? { reason } : {}) };
    } else if (raw.requirement.status === 'unavailable') {
      const reason =
        raw.requirement.reason === undefined
          ? undefined
          : str(raw.requirement.reason, ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxReasonLength, true);
      if (reason !== undefined) countText(reason);
      requirement = { status: 'unavailable', ...(reason !== undefined ? { reason } : {}) };
    } else {
      throw new Error('invalid input');
    }
    const site: NormalizedCallSite = {
      id,
      messageId,
      argument,
      path,
      bindingKey: bindingKey(argument, path),
      location: loc,
      requirement,
    };
    const list = byMessage.get(messageId);
    if (list) list.push(site);
    else byMessage.set(messageId, [site]);
  }
  for (const list of byMessage.values()) {
    list.sort((a, b) => compare(a.bindingKey, b.bindingKey) || compare(a.id, b.id));
  }
  return byMessage;
}

/**
 * Compares explicit currency bindings in caller-decoded ICU number skeletons against
 * the currency required by each supplied call site, independently on source and target.
 * Never executes Intl or infers currency from targetLocale.
 */
export function checkIcuSkeletonCurrencyBinding(
  input: IcuSkeletonCurrencyBindingInput,
): IcuSkeletonCurrencyBindingResult {
  if (!plain(input)) throw new Error('invalid input');
  const targetLocale = str(
    input.targetLocale,
    ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxLocaleLength,
  );
  if (typeof input.sourceComplete !== 'boolean' || typeof input.targetComplete !== 'boolean')
    throw new Error('invalid input');
  const seen = new Set<object>([input]);
  const source = normalizeInventory(input.source, seen);
  const target = normalizeInventory(input.target, seen);
  const callSitesByMessage = normalizeCallSites(input.callSites, seen);
  dense(input.requiredMessageIds);
  if (input.requiredMessageIds.length > ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxRequiredMessageIds)
    throw new Error('resource limit');
  const ids = new Set<string>();
  let requiredChars = 0;
  for (const rawId of input.requiredMessageIds) {
    const id = str(rawId, ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxMessageIdLength, true);
    requiredChars += id.length;
    if (requiredChars > ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    if (ids.has(id)) throw new Error('duplicate required message id');
    ids.add(id);
  }
  for (const messageId of callSitesByMessage.keys()) {
    ids.add(messageId);
  }

  const diagnostics: IcuSkeletonCurrencyDiagnostic[] = [];
  const add = (d: IcuSkeletonCurrencyDiagnostic) => {
    if (diagnostics.length >= ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(d);
  };

  for (const id of [...ids].sort(compare)) {
    const s = source.get(id);
    const t = target.get(id);
    if (!s && !t) {
      add({
        code: input.sourceComplete && input.targetComplete ? 'missing-message' : 'unknown-message',
        messageId: id,
      });
      continue;
    }
    if (!s) {
      add({
        code: input.sourceComplete ? 'missing-source-message' : 'unknown-message',
        messageId: id,
        ...(t ? { targetLocation: t.location } : {}),
      });
      continue;
    }
    if (!t) {
      add({
        code: input.targetComplete ? 'missing-message' : 'unknown-message',
        messageId: id,
        sourceLocation: s.location,
      });
      continue;
    }

    const reportObservationIssue = (o: NormalizedObservation, side: 'source' | 'target') => {
      if (o.status === 'unavailable') {
        add({
          code: 'syntax-unavailable',
          messageId: id,
          side,
          sourceLocation: s.location,
          targetLocation: t.location,
          ...(o.reason !== undefined ? { reason: o.reason } : {}),
        });
      } else if (o.status === 'unsupported' || o.unsupportedReason) {
        const reason = o.reason ?? o.unsupportedReason;
        add({
          code: 'unsupported-syntax',
          messageId: id,
          side,
          sourceLocation: s.location,
          targetLocation: t.location,
          ...(reason !== undefined ? { reason } : {}),
        });
      }
    };

    if (
      s.status !== 'parsed' ||
      s.unsupportedReason ||
      t.status !== 'parsed' ||
      t.unsupportedReason
    ) {
      if (s.status !== 'parsed' || s.unsupportedReason) reportObservationIssue(s, 'source');
      if (t.status !== 'parsed' || t.unsupportedReason) reportObservationIssue(t, 'target');
      continue;
    }

    const sites = callSitesByMessage.get(id);
    if (!sites || sites.length === 0) continue;

    const sitesByKey = new Map<string, NormalizedCallSite[]>();
    for (const site of sites) {
      const group = sitesByKey.get(site.bindingKey);
      if (group) group.push(site);
      else sitesByKey.set(site.bindingKey, [site]);
    }

    for (const key of [...sitesByKey.keys()].sort(compare)) {
      const group = sitesByKey.get(key)!;
      const sample = group[0]!;
      const fixedSites = group.filter(
        (
          site,
        ): site is NormalizedCallSite & { requirement: { status: 'fixed'; currency: string } } =>
          site.requirement.status === 'fixed',
      );
      const distinctFixedCurrencies = [
        ...new Set(fixedSites.map((site) => site.requirement.currency)),
      ].sort(compare);

      for (const site of group) {
        if (site.requirement.status === 'dynamic') {
          add({
            code: 'dynamic-currency',
            messageId: id,
            argument: site.argument,
            path: site.path,
            sourceLocation: s.location,
            targetLocation: t.location,
            callSiteId: site.id,
            callSiteLocation: site.location,
            reason: site.requirement.reason ?? 'dynamic-call-site-currency',
          });
        } else if (site.requirement.status === 'unavailable') {
          add({
            code: 'call-site-currency-unavailable',
            messageId: id,
            argument: site.argument,
            path: site.path,
            sourceLocation: s.location,
            targetLocation: t.location,
            callSiteId: site.id,
            callSiteLocation: site.location,
            reason: site.requirement.reason ?? 'call-site-currency-unavailable',
          });
        }
      }

      const contradictory = distinctFixedCurrencies.length > 1;
      if (contradictory) {
        add({
          code: 'contradictory-call-site-requirements',
          messageId: id,
          argument: sample.argument,
          path: sample.path,
          sourceLocation: s.location,
          targetLocation: t.location,
          callSiteIds: fixedSites.map((site) => site.id),
          callSiteLocations: fixedSites.map((site) => site.location),
          requiredCurrencies: distinctFixedCurrencies,
          reason: 'conflicting-call-site-currencies',
        });
      }

      for (const [side, obs] of [
        ['source', s],
        ['target', t],
      ] as const) {
        const occurrences = obs.numbers.get(key) ?? [];
        for (const occurrence of occurrences) {
          const { binding } = occurrence;
          if (binding.status === 'unavailable') {
            add({
              code: 'format-metadata-unavailable',
              messageId: id,
              side,
              argument: occurrence.name,
              path: occurrence.path,
              sourceLocation: s.location,
              targetLocation: t.location,
              reason: binding.reason ?? `${side}-format-metadata-unavailable`,
            });
            continue;
          }
          if (binding.status === 'dynamic') {
            add({
              code: 'dynamic-currency',
              messageId: id,
              side,
              argument: occurrence.name,
              path: occurrence.path,
              sourceLocation: s.location,
              targetLocation: t.location,
              ...(binding.style !== undefined ? { style: binding.style } : {}),
              ...(binding.skeleton !== undefined ? { skeleton: binding.skeleton } : {}),
              reason: binding.reason,
            });
            continue;
          }
          if (binding.status === 'unsupported-style') {
            add({
              code: 'unsupported-style',
              messageId: id,
              side,
              argument: occurrence.name,
              path: occurrence.path,
              sourceLocation: s.location,
              targetLocation: t.location,
              ...(binding.style !== undefined ? { style: binding.style } : {}),
              ...(binding.skeleton !== undefined ? { skeleton: binding.skeleton } : {}),
              reason: binding.reason,
            });
            continue;
          }
          if (binding.status === 'unsupported-skeleton') {
            add({
              code: 'unsupported-skeleton',
              messageId: id,
              side,
              argument: occurrence.name,
              path: occurrence.path,
              sourceLocation: s.location,
              targetLocation: t.location,
              skeleton: binding.skeleton,
              reason: binding.reason,
            });
            continue;
          }
          if (!contradictory && fixedSites.length > 0) {
            for (const site of fixedSites) {
              if (binding.currency !== site.requirement.currency) {
                add({
                  code: 'currency-binding-mismatch',
                  messageId: id,
                  side,
                  argument: occurrence.name,
                  path: occurrence.path,
                  sourceLocation: s.location,
                  targetLocation: t.location,
                  callSiteId: site.id,
                  callSiteLocation: site.location,
                  boundCurrency: binding.currency,
                  requiredCurrency: site.requirement.currency,
                  skeleton: binding.skeleton,
                  ...(binding.displayWidth !== undefined
                    ? { displayWidth: binding.displayWidth }
                    : {}),
                });
              }
            }
          }
        }
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compare(a.messageId, b.messageId) ||
      compare(JSON.stringify(a.path ?? []), JSON.stringify(b.path ?? [])) ||
      compare(a.argument ?? '', b.argument ?? '') ||
      compare(a.side ?? '', b.side ?? '') ||
      compare(a.callSiteId ?? '', b.callSiteId ?? '') ||
      compare(a.code, b.code) ||
      compare(a.boundCurrency ?? '', b.boundCurrency ?? '') ||
      compare(a.requiredCurrency ?? '', b.requiredCurrency ?? ''),
  );

  return {
    targetLocale,
    validatorVersion: ICU_SKELETON_CURRENCY_BINDING_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
