/** Compares caller-parsed i18next nesting calls for plural count binding changes. */
export const I18NEXT_COUNT_BINDING_LOSS_VERSION = '1.0.0';

export const I18NEXT_COUNT_BINDING_LOSS_LIMITS = {
  maxCalls: 50_000,
  maxLocaleLength: 128,
  maxNamespaceLength: 256,
  maxFamilyLength: 256,
  maxBindingIdentityLength: 1_024,
  maxPathSegments: 32,
  maxPathSegmentLength: 1_024,
  maxTotalCharacters: 4_000_000,
} as const;

export interface I18nextCountBindingKey {
  readonly locale: string;
  readonly namespace: string;
  readonly keyPath: readonly string[];
}

export type I18nextCountBinding =
  | { readonly kind: 'literal'; readonly value: number }
  | { readonly kind: 'variable'; readonly identity: string }
  | { readonly kind: 'absent' }
  | { readonly kind: 'dynamic' }
  | { readonly kind: 'unknown' };

export interface I18nextCountBindingCall {
  readonly parent: I18nextCountBindingKey;
  readonly target: I18nextCountBindingKey;
  /** Caller-resolved identity shared by the source and translated plural family. */
  readonly family: string;
  /** `absent` means the parser confirmed no count argument was supplied. */
  readonly count: I18nextCountBinding;
}

export interface I18nextCountBindingLossInput {
  readonly sourceLocale: string;
  readonly translatedLocale: string;
  readonly sourceComplete: boolean;
  readonly translatedComplete: boolean;
  readonly sourceCalls: readonly I18nextCountBindingCall[];
  readonly translatedCalls: readonly I18nextCountBindingCall[];
}

export type I18nextCountBindingCheck =
  | {
      readonly parent: I18nextCountBindingKey;
      readonly target: I18nextCountBindingKey;
      readonly family: string;
      readonly sourceCount: I18nextCountBinding;
      readonly translatedCount: I18nextCountBinding;
      readonly status: 'unchanged' | 'count-lost' | 'count-changed';
    }
  | {
      readonly parent: I18nextCountBindingKey;
      readonly target: I18nextCountBindingKey;
      readonly family: string;
      readonly status: 'inconclusive';
      readonly reason: 'dynamic-count' | 'unknown-inherited-options' | 'incomplete-inventory';
      readonly sourceCount?: I18nextCountBinding;
      readonly translatedCount?: I18nextCountBinding;
    };

export interface I18nextCountBindingLossResult {
  readonly validatorVersion: typeof I18NEXT_COUNT_BINDING_LOSS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly checks: readonly I18nextCountBindingCheck[];
}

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
function field(record: Record<string, unknown>, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, name);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}
function string(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('invalid input');
  if (value.length > limit) throw new Error('resource limit');
  return value;
}
function parseKey(raw: unknown, locale: string, budget: { chars: number }): I18nextCountBindingKey {
  if (!plain(raw)) throw new Error('invalid input');
  const keyLocale = string(field(raw, 'locale'), I18NEXT_COUNT_BINDING_LOSS_LIMITS.maxLocaleLength);
  const namespace = string(
    field(raw, 'namespace'),
    I18NEXT_COUNT_BINDING_LOSS_LIMITS.maxNamespaceLength,
  );
  const rawPath = field(raw, 'keyPath');
  dense(rawPath);
  if (
    keyLocale !== locale ||
    !rawPath.length ||
    rawPath.length > I18NEXT_COUNT_BINDING_LOSS_LIMITS.maxPathSegments
  )
    throw new Error('invalid input');
  const keyPath = rawPath.map((part) =>
    string(part, I18NEXT_COUNT_BINDING_LOSS_LIMITS.maxPathSegmentLength),
  );
  budget.chars +=
    keyLocale.length + namespace.length + keyPath.reduce((n, part) => n + part.length, 0);
  if (budget.chars > I18NEXT_COUNT_BINDING_LOSS_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');
  return { locale: keyLocale, namespace, keyPath };
}
function context(key: I18nextCountBindingKey): string {
  return JSON.stringify([key.namespace, key.keyPath]);
}
function callId(
  parent: I18nextCountBindingKey,
  target: I18nextCountBindingKey,
  family: string,
): string {
  return JSON.stringify([context(parent), context(target), family]);
}
function parseCount(raw: unknown): I18nextCountBinding {
  if (!plain(raw)) throw new Error('invalid input');
  const kind = field(raw, 'kind');
  if (kind === 'absent' || kind === 'dynamic' || kind === 'unknown') {
    if (Object.keys(raw).some((key) => key !== 'kind')) throw new Error('invalid input');
    return { kind };
  }
  if (kind === 'literal') {
    const value = field(raw, 'value');
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('invalid input');
    if (Object.keys(raw).some((key) => key !== 'kind' && key !== 'value'))
      throw new Error('invalid input');
    return { kind, value: Object.is(value, -0) ? 0 : value };
  }
  if (kind === 'variable') {
    const identity = string(
      field(raw, 'identity'),
      I18NEXT_COUNT_BINDING_LOSS_LIMITS.maxBindingIdentityLength,
    );
    if (Object.keys(raw).some((key) => key !== 'kind' && key !== 'identity'))
      throw new Error('invalid input');
    return { kind, identity };
  }
  throw new Error('invalid input');
}
interface ParsedCall {
  parent: I18nextCountBindingKey;
  target: I18nextCountBindingKey;
  family: string;
  count: I18nextCountBinding;
  id: string;
}
function parseCalls(raw: unknown, locale: string, budget: { chars: number }): ParsedCall[] {
  dense(raw);
  if (raw.length > I18NEXT_COUNT_BINDING_LOSS_LIMITS.maxCalls) throw new Error('resource limit');
  return raw.map((entry) => {
    if (!plain(entry)) throw new Error('invalid input');
    const parent = parseKey(field(entry, 'parent'), locale, budget);
    const target = parseKey(field(entry, 'target'), locale, budget);
    const family = string(
      field(entry, 'family'),
      I18NEXT_COUNT_BINDING_LOSS_LIMITS.maxFamilyLength,
    );
    const count = parseCount(field(entry, 'count'));
    const id = JSON.stringify([callId(parent, target, family), count]);
    return { parent, target, family, count, id };
  });
}
function countId(count: I18nextCountBinding): string {
  return JSON.stringify(count);
}

export function compareI18nextCountBindingLoss(
  input: I18nextCountBindingLossInput,
): I18nextCountBindingLossResult {
  if (!plain(input)) throw new Error('invalid input');
  const sourceLocale = string(
    field(input, 'sourceLocale'),
    I18NEXT_COUNT_BINDING_LOSS_LIMITS.maxLocaleLength,
  );
  const translatedLocale = string(
    field(input, 'translatedLocale'),
    I18NEXT_COUNT_BINDING_LOSS_LIMITS.maxLocaleLength,
  );
  const sourceComplete = field(input, 'sourceComplete');
  const translatedComplete = field(input, 'translatedComplete');
  if (typeof sourceComplete !== 'boolean' || typeof translatedComplete !== 'boolean')
    throw new Error('invalid input');
  const budget = { chars: 0 };
  const source = parseCalls(field(input, 'sourceCalls'), sourceLocale, budget);
  const translated = parseCalls(field(input, 'translatedCalls'), translatedLocale, budget);
  const sourceGroups = new Map<string, ParsedCall[]>();
  const translatedGroups = new Map<string, ParsedCall[]>();
  for (const [calls, groups] of [
    [source, sourceGroups],
    [translated, translatedGroups],
  ] as const) {
    for (const call of calls) {
      const id = callId(call.parent, call.target, call.family);
      const group = groups.get(id) ?? [];
      group.push(call);
      groups.set(id, group);
    }
    for (const group of groups.values())
      group.sort((a, b) => cmp(countId(a.count), countId(b.count)));
  }
  const checks: I18nextCountBindingCheck[] = [];
  for (const id of [...sourceGroups.keys()].sort(cmp)) {
    const originals = sourceGroups.get(id)!;
    const translations = translatedGroups.get(id) ?? [];
    const sample = originals[0]!;
    if (!sourceComplete || !translatedComplete) {
      checks.push({
        parent: sample.parent,
        target: sample.target,
        family: sample.family,
        status: 'inconclusive',
        reason: 'incomplete-inventory',
      });
      continue;
    }
    if (!translations.length) {
      continue;
    }
    const count = Math.min(originals.length, translations.length);
    for (let i = 0; i < count; i++) {
      const sourceCount = originals[i]!.count;
      const translatedCount = translations[i]!.count;
      const uncertain = [sourceCount, translatedCount].find(
        (item) => item.kind === 'dynamic' || item.kind === 'unknown',
      );
      if (uncertain) {
        checks.push({
          parent: sample.parent,
          target: sample.target,
          family: sample.family,
          status: 'inconclusive',
          reason: uncertain.kind === 'dynamic' ? 'dynamic-count' : 'unknown-inherited-options',
          sourceCount,
          translatedCount,
        });
        continue;
      }
      const equal = countId(sourceCount) === countId(translatedCount);
      checks.push({
        parent: sample.parent,
        target: sample.target,
        family: sample.family,
        sourceCount,
        translatedCount,
        status: equal
          ? 'unchanged'
          : translatedCount.kind === 'absent'
            ? 'count-lost'
            : 'count-changed',
      });
    }
  }
  checks.sort((a, b) =>
    cmp(
      JSON.stringify([
        context(a.parent),
        context(a.target),
        a.family,
        a.status,
        'sourceCount' in a ? a.sourceCount : null,
        'translatedCount' in a ? a.translatedCount : null,
      ]),
      JSON.stringify([
        context(b.parent),
        context(b.target),
        b.family,
        b.status,
        'sourceCount' in b ? b.sourceCount : null,
        'translatedCount' in b ? b.translatedCount : null,
      ]),
    ),
  );
  return {
    validatorVersion: I18NEXT_COUNT_BINDING_LOSS_VERSION,
    evidenceLevel: 'static_tool',
    status:
      !sourceComplete ||
      !translatedComplete ||
      checks.some((check) => check.status === 'inconclusive')
        ? 'inconclusive'
        : 'checked',
    checks,
  };
}
