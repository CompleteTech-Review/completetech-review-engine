/** Offline comparison of proportional spacing ratios across named themes using exact decimal arithmetic. */
export const THEME_SPACING_RATIO_DRIFT_VERSION = '1.0.0';

export const THEME_SPACING_RATIO_DRIFT_LIMITS = {
  maxThemesPerRevision: 200,
  maxTokensPerRevision: 20_000,
  maxPairs: 5_000,
  maxLabelLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxResolutionSteps: 1_000_000,
  maxDecimalLength: 64,
  maxDecimalDigits: 32,
  maxOutputDiagnostics: 1_000,
  maxOutputUncertainty: 1_000,
} as const;

export interface ThemeSpacingToken {
  readonly key: string;
  readonly alias?: string;
  readonly value?: string;
  readonly unit?: string;
}

export interface ThemeSpacingTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly ThemeSpacingToken[];
}

export interface ThemeSpacingInventory {
  readonly themes: readonly ThemeSpacingTheme[];
}

export interface ThemeSpacingUsage {
  readonly file: string;
  readonly line: number;
  readonly key: string;
}

export interface ThemeSpacingTokenPair {
  readonly component: string;
  readonly numerator: ThemeSpacingUsage;
  readonly denominator: ThemeSpacingUsage;
}

export interface ThemeSpacingRatioDriftInput {
  readonly before: ThemeSpacingInventory;
  readonly after: ThemeSpacingInventory;
  readonly pairs: readonly ThemeSpacingTokenPair[];
}

export interface ThemeSpacingExactRatio {
  readonly numerator: string;
  readonly denominator: string;
  readonly canonical: string;
}

export interface ThemeSpacingResolvedEndpoint {
  readonly terminalKey: string;
  readonly value: string;
  readonly unit: string;
}

export interface ThemeSpacingRatioSnapshot {
  readonly themeFile: string;
  readonly numerator: ThemeSpacingResolvedEndpoint;
  readonly denominator: ThemeSpacingResolvedEndpoint;
  readonly ratio: ThemeSpacingExactRatio;
}

export interface ThemeSpacingThemeComparison {
  readonly theme: string;
  readonly before: ThemeSpacingRatioSnapshot;
  readonly after: ThemeSpacingRatioSnapshot;
}

export interface ThemeSpacingRatioDriftDiagnostic {
  readonly code: 'theme-spacing-ratio-drift';
  readonly component: string;
  readonly numerator: ThemeSpacingUsage;
  readonly denominator: ThemeSpacingUsage;
  readonly themes: readonly [string, string];
  readonly beforeRatio: ThemeSpacingExactRatio;
  readonly afterRatios: readonly [ThemeSpacingExactRatio, ThemeSpacingExactRatio];
  readonly orderPreserved: boolean;
  readonly snapshots: {
    readonly first: ThemeSpacingThemeComparison;
    readonly second: ThemeSpacingThemeComparison;
  };
  readonly evidenceCeiling: 'static_tool';
}

export type ThemeSpacingUncertaintyCode =
  | 'unavailable-theme'
  | 'incomplete-theme'
  | 'unresolved-reference'
  | 'missing-unit'
  | 'invalid-value'
  | 'non-positive-value'
  | 'incompatible-units';

export interface ThemeSpacingUncertaintyDiagnostic {
  readonly code: ThemeSpacingUncertaintyCode;
  readonly side: 'before' | 'after';
  readonly theme: string;
  readonly themeFile?: string;
  readonly component: string;
  readonly numerator: ThemeSpacingUsage;
  readonly denominator: ThemeSpacingUsage;
  readonly role?: 'numerator' | 'denominator';
  readonly reference?: string;
  readonly numeratorUnit?: string;
  readonly denominatorUnit?: string;
  readonly evidenceCeiling: 'static_tool';
}

export interface ThemeSpacingRatioDriftResult {
  readonly comparatorVersion: string;
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly ThemeSpacingRatioDriftDiagnostic[];
  readonly uncertainty: readonly ThemeSpacingUncertaintyDiagnostic[];
  readonly truncated: boolean;
  readonly omittedDiagnostics: number;
  readonly omittedUncertainty: number;
}

interface NormalizedToken {
  readonly alias?: string;
  readonly value?: string;
  readonly unit?: string;
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedToken>;
}

interface ParsedDecimal {
  readonly scaled: bigint;
  readonly scale: number;
}

interface ReducedRatio {
  readonly p: bigint;
  readonly q: bigint;
}

type EndpointResolution =
  | {
      readonly ok: true;
      readonly endpoint: ThemeSpacingResolvedEndpoint;
      readonly decimal: ParsedDecimal;
    }
  | {
      readonly ok: false;
      readonly code:
        'unresolved-reference' | 'missing-unit' | 'invalid-value' | 'non-positive-value';
      readonly reference: string;
    };

type RatioResolution =
  | {
      readonly ok: true;
      readonly snapshot: ThemeSpacingRatioSnapshot;
      readonly ratio: ReducedRatio;
    }
  | {
      readonly ok: false;
      readonly uncertainty: ThemeSpacingUncertaintyDiagnostic;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function parsePositiveDecimal(
  raw: string,
):
  | { readonly ok: true; readonly decimal: ParsedDecimal }
  | { readonly ok: false; readonly code: 'invalid-value' | 'non-positive-value' } {
  if (/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)) {
    if (raw.length > THEME_SPACING_RATIO_DRIFT_LIMITS.maxDecimalLength) {
      throw new Error('resource limit');
    }
    if (raw.startsWith('-')) {
      return { ok: false, code: 'non-positive-value' };
    }
    const dot = raw.indexOf('.');
    const rawInt = dot === -1 ? raw : raw.slice(0, dot);
    const rawFrac = dot === -1 ? '' : raw.slice(dot + 1);
    const intPart = rawInt.replace(/^0+/, '') || '0';
    const fracPart = rawFrac.replace(/0+$/, '');
    const digits = `${intPart === '0' ? '' : intPart}${fracPart}`;
    if (digits.length === 0) {
      return { ok: false, code: 'non-positive-value' };
    }
    const significantInt = intPart === '0' ? '' : intPart;
    if (
      significantInt.length > THEME_SPACING_RATIO_DRIFT_LIMITS.maxDecimalDigits ||
      fracPart.length > THEME_SPACING_RATIO_DRIFT_LIMITS.maxDecimalDigits
    ) {
      throw new Error('resource limit');
    }
    const scaled = BigInt(`${intPart}${fracPart}`);
    if (scaled <= 0n) {
      return { ok: false, code: 'non-positive-value' };
    }
    return {
      ok: true,
      decimal: { scaled, scale: fracPart.length },
    };
  }
  return { ok: false, code: 'invalid-value' };
}

function reduceRatio(numerator: ParsedDecimal, denominator: ParsedDecimal): ReducedRatio {
  let num = numerator.scaled;
  let den = denominator.scaled;
  if (denominator.scale >= numerator.scale) {
    num *= 10n ** BigInt(denominator.scale - numerator.scale);
  } else {
    den *= 10n ** BigInt(numerator.scale - denominator.scale);
  }
  const divisor = gcd(num, den);
  return { p: num / divisor, q: den / divisor };
}

function ratiosEqual(a: ReducedRatio, b: ReducedRatio): boolean {
  return a.p === b.p && a.q === b.q;
}

function formatRatio(ratio: ReducedRatio): ThemeSpacingExactRatio {
  const numerator = ratio.p.toString();
  const denominator = ratio.q.toString();
  return {
    numerator,
    denominator,
    canonical: `${numerator}/${denominator}`,
  };
}

function orderingSign(ratio: ReducedRatio): -1 | 0 | 1 {
  return ratio.p < ratio.q ? -1 : ratio.p > ratio.q ? 1 : 0;
}

function buildInventory(
  inventory: ThemeSpacingInventory,
  label: (value: unknown) => asserts value is string,
): Map<string, NormalizedTheme> {
  if (
    !isObject(inventory) ||
    !Array.isArray(inventory.themes) ||
    inventory.themes.length > THEME_SPACING_RATIO_DRIFT_LIMITS.maxThemesPerRevision
  ) {
    throw new Error('invalid input');
  }
  const themes = new Map<string, NormalizedTheme>();
  let totalTokens = 0;
  for (const theme of inventory.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens)) {
      throw new Error('invalid theme');
    }
    label(theme.name);
    label(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    totalTokens += theme.tokens.length;
    if (totalTokens > THEME_SPACING_RATIO_DRIFT_LIMITS.maxTokensPerRevision) {
      throw new Error('resource limit');
    }
    const tokens = new Map<string, NormalizedToken>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      label(token.key);
      if (token.alias !== undefined) label(token.alias);
      if (token.value !== undefined) label(token.value);
      if (token.unit !== undefined) label(token.unit);
      if (token.alias !== undefined && (token.value !== undefined || token.unit !== undefined)) {
        throw new Error('ambiguous token');
      }
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        ...(token.value !== undefined ? { value: token.value } : {}),
        ...(token.unit !== undefined ? { unit: token.unit } : {}),
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return themes;
}

function resolveEndpoint(
  theme: NormalizedTheme,
  key: string,
  budget: { steps: number },
): EndpointResolution {
  const visited = new Set<string>();
  let reference = key;
  while (true) {
    if (++budget.steps > THEME_SPACING_RATIO_DRIFT_LIMITS.maxResolutionSteps) {
      throw new Error('resource limit');
    }
    if (visited.has(reference)) {
      return { ok: false, code: 'unresolved-reference', reference: key };
    }
    const token = theme.tokens.get(reference);
    if (!token) {
      return { ok: false, code: 'unresolved-reference', reference };
    }
    visited.add(reference);
    if (token.alias !== undefined) {
      reference = token.alias;
      continue;
    }
    if (token.value === undefined) {
      return { ok: false, code: 'unresolved-reference', reference };
    }
    const parsed = parsePositiveDecimal(token.value);
    if (!parsed.ok) {
      return { ok: false, code: parsed.code, reference };
    }
    if (token.unit === undefined) {
      return { ok: false, code: 'missing-unit', reference };
    }
    return {
      ok: true,
      endpoint: {
        terminalKey: reference,
        value: token.value,
        unit: token.unit,
      },
      decimal: parsed.decimal,
    };
  }
}

function resolveThemePairRatio(
  themes: Map<string, NormalizedTheme>,
  side: 'before' | 'after',
  themeName: string,
  pair: ThemeSpacingTokenPair,
  budget: { steps: number },
): RatioResolution {
  const theme = themes.get(themeName);
  if (!theme) {
    return {
      ok: false,
      uncertainty: {
        code: 'unavailable-theme',
        side,
        theme: themeName,
        component: pair.component,
        numerator: pair.numerator,
        denominator: pair.denominator,
        evidenceCeiling: 'static_tool',
      },
    };
  }
  if (!theme.complete) {
    return {
      ok: false,
      uncertainty: {
        code: 'incomplete-theme',
        side,
        theme: themeName,
        themeFile: theme.file,
        component: pair.component,
        numerator: pair.numerator,
        denominator: pair.denominator,
        evidenceCeiling: 'static_tool',
      },
    };
  }
  const numerator = resolveEndpoint(theme, pair.numerator.key, budget);
  if (!numerator.ok) {
    return {
      ok: false,
      uncertainty: {
        code: numerator.code,
        side,
        theme: themeName,
        themeFile: theme.file,
        component: pair.component,
        numerator: pair.numerator,
        denominator: pair.denominator,
        role: 'numerator',
        reference: numerator.reference,
        evidenceCeiling: 'static_tool',
      },
    };
  }
  const denominator = resolveEndpoint(theme, pair.denominator.key, budget);
  if (!denominator.ok) {
    return {
      ok: false,
      uncertainty: {
        code: denominator.code,
        side,
        theme: themeName,
        themeFile: theme.file,
        component: pair.component,
        numerator: pair.numerator,
        denominator: pair.denominator,
        role: 'denominator',
        reference: denominator.reference,
        evidenceCeiling: 'static_tool',
      },
    };
  }
  if (numerator.endpoint.unit !== denominator.endpoint.unit) {
    return {
      ok: false,
      uncertainty: {
        code: 'incompatible-units',
        side,
        theme: themeName,
        themeFile: theme.file,
        component: pair.component,
        numerator: pair.numerator,
        denominator: pair.denominator,
        numeratorUnit: numerator.endpoint.unit,
        denominatorUnit: denominator.endpoint.unit,
        evidenceCeiling: 'static_tool',
      },
    };
  }
  const ratio = reduceRatio(numerator.decimal, denominator.decimal);
  return {
    ok: true,
    ratio,
    snapshot: {
      themeFile: theme.file,
      numerator: numerator.endpoint,
      denominator: denominator.endpoint,
      ratio: formatRatio(ratio),
    },
  };
}

export function compareThemeSpacingRatios(
  input: ThemeSpacingRatioDriftInput,
): ThemeSpacingRatioDriftResult {
  if (
    !isObject(input) ||
    !isObject(input.before) ||
    !isObject(input.after) ||
    !Array.isArray(input.pairs) ||
    input.pairs.length > THEME_SPACING_RATIO_DRIFT_LIMITS.maxPairs
  ) {
    throw new Error('invalid input');
  }

  let characters = 0;
  function label(value: unknown): asserts value is string {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > THEME_SPACING_RATIO_DRIFT_LIMITS.maxLabelLength
    ) {
      throw new Error('invalid label');
    }
    characters += value.length;
    if (characters > THEME_SPACING_RATIO_DRIFT_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  }

  function normalizeUsage(value: unknown): ThemeSpacingUsage {
    if (!isObject(value)) throw new Error('invalid usage');
    label(value.file);
    label(value.key);
    if (typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 1) {
      throw new Error('invalid line');
    }
    return { file: value.file, line: value.line, key: value.key };
  }

  const before = buildInventory(input.before, label);
  const after = buildInventory(input.after, label);

  const pairs = new Map<string, ThemeSpacingTokenPair>();
  for (const pair of input.pairs) {
    if (!isObject(pair)) throw new Error('invalid pair');
    label(pair.component);
    const normalized: ThemeSpacingTokenPair = {
      component: pair.component,
      numerator: normalizeUsage(pair.numerator),
      denominator: normalizeUsage(pair.denominator),
    };
    const id = JSON.stringify([normalized.component, normalized.numerator, normalized.denominator]);
    if (!pairs.has(id)) {
      pairs.set(id, normalized);
    }
  }

  const orderedPairs = [...pairs.values()].sort((a, b) =>
    compareStrings(JSON.stringify(a), JSON.stringify(b)),
  );
  const themeNames = [...new Set([...before.keys(), ...after.keys()])].sort(compareStrings);
  const budget = { steps: 0 };

  const diagnostics: ThemeSpacingRatioDriftDiagnostic[] = [];
  const uncertainty: ThemeSpacingUncertaintyDiagnostic[] = [];

  for (const pair of orderedPairs) {
    const resolvedBefore = new Map<
      string,
      { readonly snapshot: ThemeSpacingRatioSnapshot; readonly ratio: ReducedRatio }
    >();
    const resolvedAfter = new Map<
      string,
      { readonly snapshot: ThemeSpacingRatioSnapshot; readonly ratio: ReducedRatio }
    >();

    for (const themeName of themeNames) {
      const beforeRes = resolveThemePairRatio(before, 'before', themeName, pair, budget);
      if (beforeRes.ok) {
        resolvedBefore.set(themeName, { snapshot: beforeRes.snapshot, ratio: beforeRes.ratio });
      } else {
        uncertainty.push(beforeRes.uncertainty);
      }

      const afterRes = resolveThemePairRatio(after, 'after', themeName, pair, budget);
      if (afterRes.ok) {
        resolvedAfter.set(themeName, { snapshot: afterRes.snapshot, ratio: afterRes.ratio });
      } else {
        uncertainty.push(afterRes.uncertainty);
      }
    }

    const comparableThemes = themeNames.filter(
      (name) => resolvedBefore.has(name) && resolvedAfter.has(name),
    );
    for (let i = 0; i < comparableThemes.length; i++) {
      const firstName = comparableThemes[i]!;
      const firstBefore = resolvedBefore.get(firstName)!;
      const firstAfter = resolvedAfter.get(firstName)!;
      for (let j = i + 1; j < comparableThemes.length; j++) {
        const secondName = comparableThemes[j]!;
        const secondBefore = resolvedBefore.get(secondName)!;
        const secondAfter = resolvedAfter.get(secondName)!;
        if (!ratiosEqual(firstBefore.ratio, secondBefore.ratio)) continue;
        if (ratiosEqual(firstAfter.ratio, secondAfter.ratio)) continue;

        const orderPreserved =
          orderingSign(firstBefore.ratio) === orderingSign(firstAfter.ratio) &&
          orderingSign(secondBefore.ratio) === orderingSign(secondAfter.ratio);

        diagnostics.push({
          code: 'theme-spacing-ratio-drift',
          component: pair.component,
          numerator: pair.numerator,
          denominator: pair.denominator,
          themes: [firstName, secondName],
          beforeRatio: firstBefore.snapshot.ratio,
          afterRatios: [firstAfter.snapshot.ratio, secondAfter.snapshot.ratio],
          orderPreserved,
          snapshots: {
            first: {
              theme: firstName,
              before: firstBefore.snapshot,
              after: firstAfter.snapshot,
            },
            second: {
              theme: secondName,
              before: secondBefore.snapshot,
              after: secondAfter.snapshot,
            },
          },
          evidenceCeiling: 'static_tool',
        });
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.component, b.component) ||
      compareStrings(a.numerator.file, b.numerator.file) ||
      a.numerator.line - b.numerator.line ||
      compareStrings(a.numerator.key, b.numerator.key) ||
      compareStrings(a.denominator.file, b.denominator.file) ||
      a.denominator.line - b.denominator.line ||
      compareStrings(a.denominator.key, b.denominator.key) ||
      compareStrings(a.themes[0], b.themes[0]) ||
      compareStrings(a.themes[1], b.themes[1]),
  );

  uncertainty.sort(
    (a, b) =>
      compareStrings(a.component, b.component) ||
      compareStrings(a.theme, b.theme) ||
      compareStrings(a.side, b.side) ||
      compareStrings(a.code, b.code) ||
      compareStrings(a.role ?? '', b.role ?? '') ||
      compareStrings(a.numerator.key, b.numerator.key) ||
      compareStrings(a.denominator.key, b.denominator.key),
  );

  const omittedDiagnostics = Math.max(
    0,
    diagnostics.length - THEME_SPACING_RATIO_DRIFT_LIMITS.maxOutputDiagnostics,
  );
  const omittedUncertainty = Math.max(
    0,
    uncertainty.length - THEME_SPACING_RATIO_DRIFT_LIMITS.maxOutputUncertainty,
  );

  return {
    comparatorVersion: THEME_SPACING_RATIO_DRIFT_VERSION,
    evidenceCeiling: 'static_tool',
    diagnostics: diagnostics.slice(0, THEME_SPACING_RATIO_DRIFT_LIMITS.maxOutputDiagnostics),
    uncertainty: uncertainty.slice(0, THEME_SPACING_RATIO_DRIFT_LIMITS.maxOutputUncertainty),
    truncated: omittedDiagnostics > 0 || omittedUncertainty > 0,
    omittedDiagnostics,
    omittedUncertainty,
  };
}
