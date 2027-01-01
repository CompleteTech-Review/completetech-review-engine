/** Offline comparison of typography font-size and line-height design-token relationships. */
export const THEME_TEXT_LINE_HEIGHT_FIT_VERSION = '1.0.0';

export const THEME_TEXT_LINE_HEIGHT_FIT_LIMITS = {
  maxThemesPerRevision: 500,
  maxTokensPerTheme: 10_000,
  maxTotalTokensPerRevision: 20_000,
  maxUsagesPerRevision: 5_000,
  maxLabelLength: 1_024,
  maxDecimalLength: 64,
  maxTotalCharacters: 1_000_000,
  maxResolutionSteps: 1_000_000,
  maxInheritanceDepth: 64,
  maxFindings: 2_000,
  maxInconclusive: 2_000,
} as const;

export type ThemeTextProperty = 'font-size' | 'line-height';

export type ThemeTextLineHeightMode = 'unitless' | 'length';

export type ThemeTextRelation = 'below' | 'equal' | 'above';

export type ThemeTextFindingStatus = 'new' | 'preexisting';

export type ThemeTextInconclusiveReason =
  | 'missing-theme'
  | 'incomplete-theme'
  | 'missing-parent-theme'
  | 'theme-inheritance-cycle'
  | 'missing-property-usage'
  | 'ambiguous-property-usage'
  | 'unresolved-alias'
  | 'alias-cycle'
  | 'missing-token'
  | 'missing-value'
  | 'missing-unit'
  | 'incompatible-units'
  | 'non-positive-font-size'
  | 'negative-line-height';

export interface ThemeTextSourceLocation {
  readonly file: string;
  readonly line: number;
}

export interface ThemeTextTokenDefinition {
  readonly key: string;
  readonly value?: string;
  readonly unit?: string;
  readonly alias?: string;
  readonly location: ThemeTextSourceLocation;
}

export interface ThemeTextTheme {
  readonly name: string;
  readonly file: string;
  readonly inherits?: string;
  readonly complete: boolean;
  readonly tokens: readonly ThemeTextTokenDefinition[];
}

export interface ThemeTextTokenUsage {
  readonly theme: string;
  readonly styleId: string;
  readonly property: ThemeTextProperty;
  readonly key: string;
  readonly location: ThemeTextSourceLocation;
}

export interface ThemeTextLineHeightFitRevision {
  readonly themes: readonly ThemeTextTheme[];
  readonly usages: readonly ThemeTextTokenUsage[];
}

export interface ThemeTextLineHeightFitInput {
  readonly before: ThemeTextLineHeightFitRevision;
  readonly after: ThemeTextLineHeightFitRevision;
}

export interface ThemeTextAliasHop {
  readonly fromTheme: string;
  readonly fromKey: string;
  readonly targetKey: string;
  readonly location: ThemeTextSourceLocation;
}

export interface ThemeTextResolvedToken {
  readonly requestedKey: string;
  readonly terminalKey: string;
  readonly terminalTheme: string;
  readonly value: string;
  readonly unit?: string;
  readonly aliasTargets: readonly ThemeTextAliasHop[];
  readonly sourceLocation: ThemeTextSourceLocation;
  readonly usageLocation: ThemeTextSourceLocation;
}

export interface ThemeTextLineBoxSnapshot {
  readonly mode: ThemeTextLineHeightMode;
  readonly fontSize: ThemeTextResolvedToken;
  readonly lineHeight: ThemeTextResolvedToken;
  readonly resolvedLineBox: {
    readonly value: string;
    readonly unit: string;
  };
  readonly relation: ThemeTextRelation;
  readonly delta: string;
}

export interface ThemeTextLineHeightFitFinding {
  readonly code: 'line-height-below-font-size';
  readonly status: ThemeTextFindingStatus;
  readonly evidenceLevel: 'static_tool';
  readonly visualTestingClaimed: false;
  readonly theme: string;
  readonly styleId: string;
  readonly before: ThemeTextLineBoxSnapshot;
  readonly after: ThemeTextLineBoxSnapshot;
  readonly message: string;
}

export interface ThemeTextLineHeightFitInconclusive {
  readonly code: 'inconclusive-comparison';
  readonly evidenceLevel: 'static_tool';
  readonly visualTestingClaimed: false;
  readonly theme: string;
  readonly styleId: string;
  readonly side: 'before' | 'after' | 'both';
  readonly reason: ThemeTextInconclusiveReason;
  readonly property?: ThemeTextProperty;
  readonly key?: string;
  readonly reference?: string;
  readonly aliasTargets?: readonly ThemeTextAliasHop[];
  readonly location?: ThemeTextSourceLocation;
  readonly message: string;
}

export interface ThemeTextLineHeightFitResult {
  readonly comparatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly visualTestingClaimed: false;
  readonly findings: readonly ThemeTextLineHeightFitFinding[];
  readonly inconclusive: readonly ThemeTextLineHeightFitInconclusive[];
  readonly truncated: boolean;
  readonly omittedFindings: number;
  readonly omittedInconclusive: number;
}

interface ExactDecimal {
  readonly coefficient: bigint;
  readonly scale: number;
}

interface NormalizedToken {
  readonly value?: ExactDecimal;
  readonly rawValue?: string;
  readonly unit?: string;
  readonly alias?: string;
  readonly location: ThemeTextSourceLocation;
}

interface NormalizedTheme {
  readonly name: string;
  readonly file: string;
  readonly inherits?: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedToken>;
}

interface NormalizedUsage {
  readonly theme: string;
  readonly styleId: string;
  readonly property: ThemeTextProperty;
  readonly key: string;
  readonly location: ThemeTextSourceLocation;
}

interface NormalizedRevision {
  readonly themes: Map<string, NormalizedTheme>;
  readonly pairs: Map<
    string,
    {
      readonly theme: string;
      readonly styleId: string;
      readonly fontSize: NormalizedUsage[];
      readonly lineHeight: NormalizedUsage[];
    }
  >;
}

const DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const ZERO_DECIMAL: ExactDecimal = { coefficient: 0n, scale: 0 };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cloneLocation(location: ThemeTextSourceLocation): ThemeTextSourceLocation {
  return { file: location.file, line: location.line };
}

function parseDecimal(value: unknown): ExactDecimal {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxDecimalLength ||
    !DECIMAL_PATTERN.test(value)
  ) {
    throw new Error('invalid decimal');
  }
  const negative = value.startsWith('-');
  const unsigned = value.startsWith('-') || value.startsWith('+') ? value.slice(1) : value;
  const dot = unsigned.indexOf('.');
  if (dot === -1) {
    const coeff = BigInt(unsigned);
    return { coefficient: negative ? -coeff : coeff, scale: 0 };
  }
  const integerPart = unsigned.slice(0, dot);
  const fractionalPart = unsigned.slice(dot + 1);
  const digits = `${integerPart}${fractionalPart}`;
  const coeff = BigInt(digits);
  return { coefficient: negative ? -coeff : coeff, scale: fractionalPart.length };
}

function pow10(exponent: number): bigint {
  return 10n ** BigInt(exponent);
}

function compareDecimals(a: ExactDecimal, b: ExactDecimal): -1 | 0 | 1 {
  const maxScale = Math.max(a.scale, b.scale);
  const aScaled = a.coefficient * pow10(maxScale - a.scale);
  const bScaled = b.coefficient * pow10(maxScale - b.scale);
  return aScaled < bScaled ? -1 : aScaled > bScaled ? 1 : 0;
}

function subtractDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const maxScale = Math.max(a.scale, b.scale);
  const aScaled = a.coefficient * pow10(maxScale - a.scale);
  const bScaled = b.coefficient * pow10(maxScale - b.scale);
  return { coefficient: aScaled - bScaled, scale: maxScale };
}

function multiplyDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  return {
    coefficient: a.coefficient * b.coefficient,
    scale: a.scale + b.scale,
  };
}

function formatDecimal(decimal: ExactDecimal): string {
  if (decimal.coefficient === 0n) return '0';
  const negative = decimal.coefficient < 0n;
  const digits = (negative ? -decimal.coefficient : decimal.coefficient).toString();
  if (decimal.scale === 0) {
    return negative ? `-${digits}` : digits;
  }
  const padded = digits.padStart(decimal.scale + 1, '0');
  const split = padded.length - decimal.scale;
  const intPart = padded.slice(0, split);
  const fracPart = padded.slice(split).replace(/0+$/, '');
  const formatted = fracPart.length > 0 ? `${intPart}.${fracPart}` : intPart;
  return negative ? `-${formatted}` : formatted;
}

function checkLocation(
  value: unknown,
  checkLabel: (input: unknown) => asserts input is string,
): ThemeTextSourceLocation {
  if (!isObject(value)) throw new Error('invalid location');
  checkLabel(value.file);
  if (typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 1) {
    throw new Error('invalid line');
  }
  return { file: value.file, line: value.line };
}

function buildRevision(
  revision: ThemeTextLineHeightFitRevision,
  checkLabel: (input: unknown) => asserts input is string,
): NormalizedRevision {
  if (!isObject(revision) || !Array.isArray(revision.themes) || !Array.isArray(revision.usages)) {
    throw new Error('invalid input');
  }
  if (revision.themes.length > THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxThemesPerRevision) {
    throw new Error('resource limit');
  }
  if (revision.usages.length > THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxUsagesPerRevision) {
    throw new Error('resource limit');
  }

  const themes = new Map<string, NormalizedTheme>();
  let totalTokens = 0;
  for (const theme of revision.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens)) {
      throw new Error('invalid theme');
    }
    checkLabel(theme.name);
    checkLabel(theme.file);
    if (theme.inherits !== undefined) checkLabel(theme.inherits);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    if (theme.tokens.length > THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxTokensPerTheme) {
      throw new Error('resource limit');
    }
    totalTokens += theme.tokens.length;
    if (totalTokens > THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxTotalTokensPerRevision) {
      throw new Error('resource limit');
    }

    const tokens = new Map<string, NormalizedToken>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      checkLabel(token.key);
      if (tokens.has(token.key)) throw new Error('duplicate token');
      if (token.alias !== undefined) checkLabel(token.alias);
      if (token.unit !== undefined) checkLabel(token.unit);
      const parsedValue = token.value !== undefined ? parseDecimal(token.value) : undefined;
      const location = checkLocation(token.location, checkLabel);
      tokens.set(token.key, {
        ...(parsedValue !== undefined ? { value: parsedValue } : {}),
        ...(token.value !== undefined ? { rawValue: formatDecimal(parsedValue!) } : {}),
        ...(token.unit !== undefined ? { unit: token.unit } : {}),
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        location,
      });
    }

    themes.set(theme.name, {
      name: theme.name,
      file: theme.file,
      ...(theme.inherits !== undefined ? { inherits: theme.inherits } : {}),
      complete: theme.complete,
      tokens,
    });
  }

  const pairs = new Map<
    string,
    {
      theme: string;
      styleId: string;
      fontSize: NormalizedUsage[];
      lineHeight: NormalizedUsage[];
    }
  >();

  for (const usage of revision.usages) {
    if (!isObject(usage)) throw new Error('invalid usage');
    checkLabel(usage.theme);
    checkLabel(usage.styleId);
    checkLabel(usage.key);
    if (usage.property !== 'font-size' && usage.property !== 'line-height') {
      throw new Error('invalid property');
    }
    const location = checkLocation(usage.location, checkLabel);
    const normalized: NormalizedUsage = {
      theme: usage.theme,
      styleId: usage.styleId,
      property: usage.property,
      key: usage.key,
      location,
    };
    const pairKey = JSON.stringify([normalized.theme, normalized.styleId]);
    let entry = pairs.get(pairKey);
    if (!entry) {
      entry = {
        theme: normalized.theme,
        styleId: normalized.styleId,
        fontSize: [],
        lineHeight: [],
      };
      pairs.set(pairKey, entry);
    }
    if (normalized.property === 'font-size') {
      entry.fontSize.push(normalized);
    } else {
      entry.lineHeight.push(normalized);
    }
  }

  return { themes, pairs };
}

type ThemeChainResult =
  | { readonly ok: true; readonly chain: readonly NormalizedTheme[] }
  | {
      readonly ok: false;
      readonly reason:
        'missing-theme' | 'incomplete-theme' | 'missing-parent-theme' | 'theme-inheritance-cycle';
      readonly reference?: string;
      readonly location?: ThemeTextSourceLocation;
    };

function buildThemeChain(
  themes: Map<string, NormalizedTheme>,
  themeName: string,
): ThemeChainResult {
  const chain: NormalizedTheme[] = [];
  const visited = new Set<string>();
  let currentName: string | undefined = themeName;
  while (currentName !== undefined) {
    if (visited.has(currentName)) {
      return {
        ok: false,
        reason: 'theme-inheritance-cycle',
        reference: currentName,
      };
    }
    if (chain.length >= THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxInheritanceDepth) {
      throw new Error('resource limit');
    }
    const theme = themes.get(currentName);
    if (!theme) {
      return {
        ok: false,
        reason: chain.length === 0 ? 'missing-theme' : 'missing-parent-theme',
        reference: currentName,
      };
    }
    if (!theme.complete) {
      return {
        ok: false,
        reason: 'incomplete-theme',
        reference: currentName,
        location: { file: theme.file, line: 1 },
      };
    }
    visited.add(currentName);
    chain.push(theme);
    currentName = theme.inherits;
  }
  return { ok: true, chain };
}

type ResolvedProperty =
  | {
      readonly ok: true;
      readonly resolved: ThemeTextResolvedToken;
      readonly decimal: ExactDecimal;
    }
  | {
      readonly ok: false;
      readonly reason: ThemeTextInconclusiveReason;
      readonly property: ThemeTextProperty;
      readonly key: string;
      readonly reference?: string;
      readonly aliasTargets: readonly ThemeTextAliasHop[];
      readonly location?: ThemeTextSourceLocation;
    };

function lookupInChain(
  chain: readonly NormalizedTheme[],
  key: string,
): { readonly theme: NormalizedTheme; readonly token: NormalizedToken } | undefined {
  for (const theme of chain) {
    const token = theme.tokens.get(key);
    if (token) return { theme, token };
  }
  return undefined;
}

function resolvePropertyToken(
  chain: readonly NormalizedTheme[],
  usage: NormalizedUsage,
  budget: { steps: number },
): ResolvedProperty {
  const visited = new Set<string>();
  const aliasTargets: ThemeTextAliasHop[] = [];
  let currentKey = usage.key;
  let lastLocation: ThemeTextSourceLocation | undefined = usage.location;

  while (true) {
    if (++budget.steps > THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxResolutionSteps) {
      throw new Error('resource limit');
    }
    if (visited.has(currentKey)) {
      return {
        ok: false,
        reason: 'alias-cycle',
        property: usage.property,
        key: usage.key,
        reference: currentKey,
        aliasTargets,
        ...(lastLocation ? { location: cloneLocation(lastLocation) } : {}),
      };
    }
    const found = lookupInChain(chain, currentKey);
    if (!found) {
      return {
        ok: false,
        reason: aliasTargets.length > 0 ? 'unresolved-alias' : 'missing-token',
        property: usage.property,
        key: usage.key,
        reference: currentKey,
        aliasTargets,
        ...(lastLocation ? { location: cloneLocation(lastLocation) } : {}),
      };
    }
    visited.add(currentKey);
    lastLocation = found.token.location;
    if (found.token.alias !== undefined) {
      aliasTargets.push({
        fromTheme: found.theme.name,
        fromKey: currentKey,
        targetKey: found.token.alias,
        location: cloneLocation(found.token.location),
      });
      currentKey = found.token.alias;
      continue;
    }
    if (found.token.value === undefined || found.token.rawValue === undefined) {
      return {
        ok: false,
        reason: 'missing-value',
        property: usage.property,
        key: usage.key,
        reference: currentKey,
        aliasTargets,
        location: cloneLocation(found.token.location),
      };
    }
    return {
      ok: true,
      decimal: found.token.value,
      resolved: {
        requestedKey: usage.key,
        terminalKey: currentKey,
        terminalTheme: found.theme.name,
        value: found.token.rawValue,
        ...(found.token.unit !== undefined ? { unit: found.token.unit } : {}),
        aliasTargets,
        sourceLocation: cloneLocation(found.token.location),
        usageLocation: cloneLocation(usage.location),
      },
    };
  }
}

type SideResolution =
  | { readonly ok: true; readonly snapshot: ThemeTextLineBoxSnapshot }
  | {
      readonly ok: false;
      readonly reason: ThemeTextInconclusiveReason;
      readonly property?: ThemeTextProperty;
      readonly key?: string;
      readonly reference?: string;
      readonly aliasTargets?: readonly ThemeTextAliasHop[];
      readonly location?: ThemeTextSourceLocation;
    };

function resolveRevisionPair(
  revision: NormalizedRevision,
  pairKey: string,
  budget: { steps: number },
): SideResolution {
  const pair = revision.pairs.get(pairKey);
  if (!pair) {
    return { ok: false, reason: 'missing-property-usage' };
  }
  if (pair.fontSize.length === 0) {
    return { ok: false, reason: 'missing-property-usage', property: 'font-size' };
  }
  if (pair.lineHeight.length === 0) {
    return { ok: false, reason: 'missing-property-usage', property: 'line-height' };
  }
  if (pair.fontSize.length > 1) {
    return {
      ok: false,
      reason: 'ambiguous-property-usage',
      property: 'font-size',
      location: cloneLocation(pair.fontSize[0]!.location),
    };
  }
  if (pair.lineHeight.length > 1) {
    return {
      ok: false,
      reason: 'ambiguous-property-usage',
      property: 'line-height',
      location: cloneLocation(pair.lineHeight[0]!.location),
    };
  }

  const chainResult = buildThemeChain(revision.themes, pair.theme);
  if (!chainResult.ok) {
    return {
      ok: false,
      reason: chainResult.reason,
      ...(chainResult.reference !== undefined ? { reference: chainResult.reference } : {}),
      ...(chainResult.location !== undefined ? { location: chainResult.location } : {}),
    };
  }

  const fontSizeUsage = pair.fontSize[0]!;
  const lineHeightUsage = pair.lineHeight[0]!;
  const fontSizeRes = resolvePropertyToken(chainResult.chain, fontSizeUsage, budget);
  if (!fontSizeRes.ok) {
    return {
      ok: false,
      reason: fontSizeRes.reason,
      property: fontSizeRes.property,
      key: fontSizeRes.key,
      ...(fontSizeRes.reference !== undefined ? { reference: fontSizeRes.reference } : {}),
      aliasTargets: fontSizeRes.aliasTargets,
      ...(fontSizeRes.location !== undefined ? { location: fontSizeRes.location } : {}),
    };
  }
  const lineHeightRes = resolvePropertyToken(chainResult.chain, lineHeightUsage, budget);
  if (!lineHeightRes.ok) {
    return {
      ok: false,
      reason: lineHeightRes.reason,
      property: lineHeightRes.property,
      key: lineHeightRes.key,
      ...(lineHeightRes.reference !== undefined ? { reference: lineHeightRes.reference } : {}),
      aliasTargets: lineHeightRes.aliasTargets,
      ...(lineHeightRes.location !== undefined ? { location: lineHeightRes.location } : {}),
    };
  }

  if (fontSizeRes.resolved.unit === undefined) {
    return {
      ok: false,
      reason: 'missing-unit',
      property: 'font-size',
      key: fontSizeUsage.key,
      reference: fontSizeRes.resolved.terminalKey,
      aliasTargets: fontSizeRes.resolved.aliasTargets,
      location: fontSizeRes.resolved.sourceLocation,
    };
  }
  if (compareDecimals(fontSizeRes.decimal, ZERO_DECIMAL) <= 0) {
    return {
      ok: false,
      reason: 'non-positive-font-size',
      property: 'font-size',
      key: fontSizeUsage.key,
      reference: fontSizeRes.resolved.terminalKey,
      aliasTargets: fontSizeRes.resolved.aliasTargets,
      location: fontSizeRes.resolved.sourceLocation,
    };
  }
  if (compareDecimals(lineHeightRes.decimal, ZERO_DECIMAL) < 0) {
    return {
      ok: false,
      reason: 'negative-line-height',
      property: 'line-height',
      key: lineHeightUsage.key,
      reference: lineHeightRes.resolved.terminalKey,
      aliasTargets: lineHeightRes.resolved.aliasTargets,
      location: lineHeightRes.resolved.sourceLocation,
    };
  }

  const fontSizeUnit = fontSizeRes.resolved.unit;
  const lineHeightUnit = lineHeightRes.resolved.unit;

  let mode: ThemeTextLineHeightMode;
  let lineBoxDecimal: ExactDecimal;

  if (lineHeightUnit === undefined) {
    mode = 'unitless';
    lineBoxDecimal = multiplyDecimals(fontSizeRes.decimal, lineHeightRes.decimal);
  } else {
    if (lineHeightUnit !== fontSizeUnit) {
      return {
        ok: false,
        reason: 'incompatible-units',
        property: 'line-height',
        key: lineHeightUsage.key,
        reference: lineHeightRes.resolved.terminalKey,
        aliasTargets: lineHeightRes.resolved.aliasTargets,
        location: lineHeightRes.resolved.sourceLocation,
      };
    }
    mode = 'length';
    lineBoxDecimal = lineHeightRes.decimal;
  }

  const cmp = compareDecimals(lineBoxDecimal, fontSizeRes.decimal);
  const relation: ThemeTextRelation = cmp < 0 ? 'below' : cmp > 0 ? 'above' : 'equal';
  const delta = formatDecimal(subtractDecimals(lineBoxDecimal, fontSizeRes.decimal));

  return {
    ok: true,
    snapshot: {
      mode,
      fontSize: fontSizeRes.resolved,
      lineHeight: lineHeightRes.resolved,
      resolvedLineBox: {
        value: formatDecimal(lineBoxDecimal),
        unit: fontSizeUnit,
      },
      relation,
      delta,
    },
  };
}

function makeInconclusiveMessage(reason: ThemeTextInconclusiveReason): string {
  return `Comparison is inconclusive (${reason}); no token relationship change is asserted.`;
}

function makeFindingMessage(status: ThemeTextFindingStatus): string {
  if (status === 'new') {
    return 'Resolved line-height token value is smaller than resolved font-size token value in the after snapshot (previously equal or larger). Token relationship change only.';
  }
  return 'Resolved line-height token value remains smaller than resolved font-size token value in both snapshots. Token relationship only.';
}

/**
 * Compare typography style token pairs across two revisions for VisualGuard Tier 0 checks.
 * Uses exact BigInt decimal arithmetic and keeps incomplete comparisons inconclusive.
 */
export function compareThemeTextLineHeightFit(
  input: ThemeTextLineHeightFitInput,
): ThemeTextLineHeightFitResult {
  if (!isObject(input) || !isObject(input.before) || !isObject(input.after)) {
    throw new Error('invalid input');
  }

  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxLabelLength
    ) {
      throw new Error('invalid label');
    }
    characters += value.length;
    if (characters > THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  }

  const before = buildRevision(input.before, checkLabel);
  const after = buildRevision(input.after, checkLabel);

  const pairKeys = [...new Set([...before.pairs.keys(), ...after.pairs.keys()])].sort(
    compareStrings,
  );

  const findings: ThemeTextLineHeightFitFinding[] = [];
  const inconclusive: ThemeTextLineHeightFitInconclusive[] = [];
  const budget = { steps: 0 };

  for (const pairKey of pairKeys) {
    const [theme, styleId] = JSON.parse(pairKey) as [string, string];
    const beforeRes = resolveRevisionPair(before, pairKey, budget);
    const afterRes = resolveRevisionPair(after, pairKey, budget);

    if (!beforeRes.ok || !afterRes.ok) {
      if (!beforeRes.ok && !afterRes.ok && beforeRes.reason === afterRes.reason) {
        const chosen = afterRes;
        inconclusive.push({
          code: 'inconclusive-comparison',
          evidenceLevel: 'static_tool',
          visualTestingClaimed: false,
          theme,
          styleId,
          side: 'both',
          reason: chosen.reason,
          ...(chosen.property !== undefined ? { property: chosen.property } : {}),
          ...(chosen.key !== undefined ? { key: chosen.key } : {}),
          ...(chosen.reference !== undefined ? { reference: chosen.reference } : {}),
          ...(chosen.aliasTargets !== undefined ? { aliasTargets: chosen.aliasTargets } : {}),
          ...(chosen.location !== undefined ? { location: chosen.location } : {}),
          message: makeInconclusiveMessage(chosen.reason),
        });
      } else {
        if (!beforeRes.ok) {
          inconclusive.push({
            code: 'inconclusive-comparison',
            evidenceLevel: 'static_tool',
            visualTestingClaimed: false,
            theme,
            styleId,
            side: 'before',
            reason: beforeRes.reason,
            ...(beforeRes.property !== undefined ? { property: beforeRes.property } : {}),
            ...(beforeRes.key !== undefined ? { key: beforeRes.key } : {}),
            ...(beforeRes.reference !== undefined ? { reference: beforeRes.reference } : {}),
            ...(beforeRes.aliasTargets !== undefined
              ? { aliasTargets: beforeRes.aliasTargets }
              : {}),
            ...(beforeRes.location !== undefined ? { location: beforeRes.location } : {}),
            message: makeInconclusiveMessage(beforeRes.reason),
          });
        }
        if (!afterRes.ok) {
          inconclusive.push({
            code: 'inconclusive-comparison',
            evidenceLevel: 'static_tool',
            visualTestingClaimed: false,
            theme,
            styleId,
            side: 'after',
            reason: afterRes.reason,
            ...(afterRes.property !== undefined ? { property: afterRes.property } : {}),
            ...(afterRes.key !== undefined ? { key: afterRes.key } : {}),
            ...(afterRes.reference !== undefined ? { reference: afterRes.reference } : {}),
            ...(afterRes.aliasTargets !== undefined ? { aliasTargets: afterRes.aliasTargets } : {}),
            ...(afterRes.location !== undefined ? { location: afterRes.location } : {}),
            message: makeInconclusiveMessage(afterRes.reason),
          });
        }
      }
      continue;
    }

    if (afterRes.snapshot.relation === 'below') {
      const status: ThemeTextFindingStatus =
        beforeRes.snapshot.relation === 'below' ? 'preexisting' : 'new';
      findings.push({
        code: 'line-height-below-font-size',
        status,
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        theme,
        styleId,
        before: beforeRes.snapshot,
        after: afterRes.snapshot,
        message: makeFindingMessage(status),
      });
    }
  }

  findings.sort((a, b) => compareStrings(a.theme, b.theme) || compareStrings(a.styleId, b.styleId));
  inconclusive.sort(
    (a, b) =>
      compareStrings(a.theme, b.theme) ||
      compareStrings(a.styleId, b.styleId) ||
      compareStrings(a.side, b.side) ||
      compareStrings(a.reason, b.reason),
  );

  const omittedFindings = Math.max(
    0,
    findings.length - THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxFindings,
  );
  const omittedInconclusive = Math.max(
    0,
    inconclusive.length - THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxInconclusive,
  );

  return {
    comparatorVersion: THEME_TEXT_LINE_HEIGHT_FIT_VERSION,
    evidenceLevel: 'static_tool',
    visualTestingClaimed: false,
    findings: findings.slice(0, THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxFindings),
    inconclusive: inconclusive.slice(0, THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxInconclusive),
    truncated: omittedFindings > 0 || omittedInconclusive > 0,
    omittedFindings,
    omittedInconclusive,
  };
}
