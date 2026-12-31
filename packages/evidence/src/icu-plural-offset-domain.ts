/** Offline reachability analysis over caller-supplied ICU plural count samples. */

export const ICU_PLURAL_OFFSET_DOMAIN_VERSION = '1.0.0';

export const ICU_PLURAL_OFFSET_DOMAIN_LIMITS = {
  maxSamples: 10_000,
  maxBranches: 64,
  maxCategories: 10_000,
  maxArgumentLength: 1_024,
  maxLocaleLength: 128,
  maxTotalCharacters: 1_000_000,
} as const;

export type IcuPluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
export interface IcuPluralDomainSide {
  readonly locale: string;
  readonly offset?: number;
  /** Explicit category observations keyed by the offset-adjusted integer count. */
  readonly categories: readonly { readonly count: number; readonly category: IcuPluralCategory }[];
  readonly selectors: readonly string[];
}
export interface IcuPluralOffsetDomainInput {
  readonly argument: string;
  readonly samples: readonly number[];
  readonly source: IcuPluralDomainSide;
  readonly target: IcuPluralDomainSide;
  readonly provenance: {
    readonly origin: 'executed' | 'caller_claimed' | 'model_inferred';
    readonly tool: string;
    readonly version: string;
  };
}
export interface IcuPluralOffsetDomainResult {
  readonly validatorVersion: string;
  readonly sourceLocale: string;
  readonly targetLocale: string;
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly sampleDomain: readonly number[];
  readonly diagnostics: readonly {
    readonly code: 'target-branch-unreachable' | 'category-evidence-missing';
    readonly selector: string;
    readonly witnessCounts?: readonly number[];
  }[];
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
function boundedString(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  return value;
}
const CATEGORIES = new Set<IcuPluralCategory>(['zero', 'one', 'two', 'few', 'many', 'other']);

function side(raw: unknown): {
  locale: string;
  offset: number;
  selectors: Set<string>;
  categories: Map<number, IcuPluralCategory>;
} {
  if (!plain(raw)) throw new Error('invalid input');
  const locale = boundedString(raw.locale, ICU_PLURAL_OFFSET_DOMAIN_LIMITS.maxLocaleLength);
  const offset = raw.offset === undefined ? 0 : raw.offset;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
    throw new Error('invalid input');
  dense(raw.selectors);
  if (raw.selectors.length > ICU_PLURAL_OFFSET_DOMAIN_LIMITS.maxBranches)
    throw new Error('resource limit');
  const selectors = new Set<string>();
  for (const selector of raw.selectors) {
    if (typeof selector !== 'string' || !selector) throw new Error('invalid input');
    if (selector.length > ICU_PLURAL_OFFSET_DOMAIN_LIMITS.maxArgumentLength)
      throw new Error('resource limit');
    if (
      selector !== 'other' &&
      !CATEGORIES.has(selector as IcuPluralCategory) &&
      !/^=-?(?:0|[1-9]\d*)$/.test(selector)
    )
      throw new Error('invalid input');
    if (selector.startsWith('=') && !Number.isSafeInteger(Number(selector.slice(1))))
      throw new Error('invalid input');
    if (selectors.has(selector)) throw new Error('invalid input');
    selectors.add(selector);
  }
  if (!selectors.has('other')) throw new Error('invalid input');
  dense(raw.categories);
  if (raw.categories.length > ICU_PLURAL_OFFSET_DOMAIN_LIMITS.maxCategories)
    throw new Error('resource limit');
  const categories = new Map<number, IcuPluralCategory>();
  for (const entry of raw.categories) {
    if (
      !plain(entry) ||
      !Number.isSafeInteger(entry.count) ||
      (entry.count as number) < 0 ||
      !CATEGORIES.has(entry.category as IcuPluralCategory)
    )
      throw new Error('invalid input');
    if (categories.has(entry.count as number)) throw new Error('invalid input');
    categories.set(entry.count as number, entry.category as IcuPluralCategory);
  }
  return { locale, offset, selectors, categories };
}

function route(
  sample: number,
  value: ReturnType<typeof side>,
): { selector?: string; missingCategory: boolean } {
  const exact = `=${sample}`;
  if (value.selectors.has(exact)) return { selector: exact, missingCategory: false };
  const adjusted = sample - value.offset;
  if (adjusted < 0) return { selector: 'other', missingCategory: false };
  const category = value.categories.get(adjusted);
  if (category === undefined) return { missingCategory: true };
  return { selector: value.selectors.has(category) ? category : 'other', missingCategory: false };
}

export function analyzeIcuPluralOffsetDomain(
  input: IcuPluralOffsetDomainInput,
): IcuPluralOffsetDomainResult {
  if (!plain(input) || !plain(input.provenance)) throw new Error('invalid input');
  const argument = boundedString(input.argument, ICU_PLURAL_OFFSET_DOMAIN_LIMITS.maxArgumentLength);
  const { provenance } = input;
  if (
    !['executed', 'caller_claimed', 'model_inferred'].includes(provenance.origin) ||
    typeof provenance.tool !== 'string' ||
    !provenance.tool.trim() ||
    typeof provenance.version !== 'string' ||
    !provenance.version.trim()
  )
    throw new Error('invalid input');
  dense(input.samples);
  if (input.samples.length > ICU_PLURAL_OFFSET_DOMAIN_LIMITS.maxSamples)
    throw new Error('resource limit');
  const samples: number[] = [];
  const seen = new Set<number>();
  for (const sample of input.samples) {
    if (typeof sample !== 'number' || !Number.isSafeInteger(sample) || sample < 0)
      throw new Error('invalid input');
    if (!seen.has(sample)) samples.push(sample);
    seen.add(sample);
  }
  samples.sort((a, b) => a - b);
  const source = side(input.source);
  const target = side(input.target);
  let chars =
    argument.length +
    source.locale.length +
    target.locale.length +
    provenance.tool.length +
    provenance.version.length;
  for (const item of [input.source, input.target])
    for (const selector of item.selectors) chars += selector.length;
  if (chars > ICU_PLURAL_OFFSET_DOMAIN_LIMITS.maxTotalCharacters) throw new Error('resource limit');

  const reachableSource = new Set<string>();
  const reachableTarget = new Map<string, number[]>();
  let missingCategory = false;
  for (const sample of samples) {
    const from = route(sample, source);
    const to = route(sample, target);
    if (from.selector) reachableSource.add(from.selector);
    if (to.selector) {
      const witnesses = reachableTarget.get(to.selector) ?? [];
      witnesses.push(sample);
      reachableTarget.set(to.selector, witnesses);
    }
    missingCategory ||= from.missingCategory || to.missingCategory;
  }
  const diagnostics: IcuPluralOffsetDomainResult['diagnostics'][number][] = [];
  for (const selector of [...target.selectors].sort()) {
    if (
      selector !== 'other' &&
      reachableSource.has(selector) &&
      !reachableTarget.has(selector) &&
      !missingCategory
    ) {
      diagnostics.push({
        code: 'target-branch-unreachable',
        selector,
        witnessCounts: samples.filter((n) => route(n, source).selector === selector),
      });
    }
  }
  if (missingCategory) diagnostics.push({ code: 'category-evidence-missing', selector: argument });
  return {
    validatorVersion: ICU_PLURAL_OFFSET_DOMAIN_VERSION,
    sourceLocale: source.locale,
    targetLocale: target.locale,
    evidenceLevel: provenance.origin === 'executed' ? 'static_tool' : 'model_inferred',
    sampleDomain: samples,
    diagnostics,
  };
}
