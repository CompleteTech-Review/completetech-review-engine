/** Offline detection of newly divergent ordering across themes for named numeric token scales. */
export const THEME_SCALE_PARITY_VERSION = '1.0.0';

export const THEME_SCALE_PARITY_LIMITS = {
  maxScalesPerRevision: 200,
  maxTokensPerScale: 500,
  maxThemesPerRevision: 200,
  maxTokensPerTheme: 10_000,
  maxTotalTokensPerRevision: 20_000,
  maxLabelLength: 512,
  maxTotalCharacters: 1_000_000,
  maxResolutionSteps: 100_000,
  maxOutputMismatches: 1_000,
  maxOutputUnassessed: 1_000,
} as const;

export interface ThemeScaleSourceLocation {
  readonly file: string;
  readonly line: number;
}

export interface ThemeScaleToken {
  readonly key: string;
  readonly value?: number;
  readonly unit?: string;
  readonly alias?: string;
  readonly location: ThemeScaleSourceLocation;
}

export interface ThemeScaleTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly ThemeScaleToken[];
}

export interface ThemeScaleDefinition {
  readonly name: string;
  readonly tokens: readonly string[];
  readonly location: ThemeScaleSourceLocation;
}

export interface ThemeScaleRevision {
  readonly scales: readonly ThemeScaleDefinition[];
  readonly themes: readonly ThemeScaleTheme[];
}

export interface ThemeScaleParityInput {
  readonly referenceTheme: string;
  readonly before: ThemeScaleRevision;
  readonly after: ThemeScaleRevision;
}

export type ThemeScaleOrderRelation = 'lt' | 'eq' | 'gt';

export interface ThemeScaleResolvedEndpoint {
  readonly key: string;
  readonly terminalKey: string;
  readonly value: number;
  readonly unit: string;
  readonly location: ThemeScaleSourceLocation;
}

export interface ThemeScalePairSnapshot {
  readonly lower: ThemeScaleResolvedEndpoint;
  readonly upper: ThemeScaleResolvedEndpoint;
  readonly relation: ThemeScaleOrderRelation;
  readonly delta: number;
}

export type ThemeScaleMismatchKind = 'equal' | 'reversed' | 'diverged';

export interface ThemeScaleParityMismatch {
  readonly code: 'theme-scale-order-mismatch';
  readonly kind: ThemeScaleMismatchKind;
  readonly scale: string;
  readonly referenceTheme: string;
  readonly theme: string;
  readonly lowerKey: string;
  readonly upperKey: string;
  readonly scaleLocation: {
    readonly before: ThemeScaleSourceLocation;
    readonly after: ThemeScaleSourceLocation;
  };
  readonly before: {
    readonly reference: ThemeScalePairSnapshot;
    readonly theme: ThemeScalePairSnapshot;
  };
  readonly after: {
    readonly reference: ThemeScalePairSnapshot;
    readonly theme: ThemeScalePairSnapshot;
  };
}

export type ThemeScaleUnassessedCode =
  | 'changed-scale-definition'
  | 'missing-reference-theme'
  | 'incomplete-theme'
  | 'missing-token'
  | 'unresolved-alias'
  | 'missing-unit'
  | 'incompatible-units';

export interface ThemeScaleUnassessedDiagnostic {
  readonly code: ThemeScaleUnassessedCode;
  readonly scale: string;
  readonly theme?: string;
  readonly lowerKey?: string;
  readonly upperKey?: string;
  readonly side?: 'before' | 'after' | 'both';
  readonly tokenKey?: string;
  readonly reference?: string;
  readonly location?: ThemeScaleSourceLocation;
}

export interface ThemeScaleParityResult {
  readonly comparatorVersion: string;
  readonly mismatches: readonly ThemeScaleParityMismatch[];
  readonly unassessed: readonly ThemeScaleUnassessedDiagnostic[];
  readonly truncated: boolean;
  readonly omittedMismatches: number;
  readonly omittedUnassessed: number;
}

interface NormalizedToken {
  readonly value?: number;
  readonly unit?: string;
  readonly alias?: string;
  readonly location: ThemeScaleSourceLocation;
}

interface NormalizedTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedToken>;
}

interface NormalizedScale {
  readonly name: string;
  readonly tokens: readonly string[];
  readonly location: ThemeScaleSourceLocation;
}

interface NormalizedRevision {
  readonly scales: Map<string, NormalizedScale>;
  readonly themes: Map<string, NormalizedTheme>;
}

type EndpointResolution =
  | { readonly ok: true; readonly endpoint: ThemeScaleResolvedEndpoint }
  | {
      readonly ok: false;
      readonly code: 'missing-token' | 'unresolved-alias' | 'missing-unit';
      readonly reference?: string;
      readonly location?: ThemeScaleSourceLocation;
    };

type ResolvedPair =
  | {
      readonly ok: true;
      readonly before: ThemeScalePairSnapshot;
      readonly after: ThemeScalePairSnapshot;
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly ThemeScaleUnassessedDiagnostic[];
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cloneLocation(location: ThemeScaleSourceLocation): ThemeScaleSourceLocation {
  return { file: location.file, line: location.line };
}

function relationOf(lower: number, upper: number): ThemeScaleOrderRelation {
  return lower < upper ? 'lt' : lower > upper ? 'gt' : 'eq';
}

function checkLocation(
  value: unknown,
  checkLabel: (input: unknown) => asserts input is string,
): ThemeScaleSourceLocation {
  if (!isObject(value)) throw new Error('invalid location');
  checkLabel(value.file);
  if (typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 1) {
    throw new Error('invalid line');
  }
  return { file: value.file, line: value.line };
}

function buildRevision(
  revision: ThemeScaleRevision,
  checkLabel: (input: unknown) => asserts input is string,
): NormalizedRevision {
  if (!isObject(revision) || !Array.isArray(revision.scales) || !Array.isArray(revision.themes)) {
    throw new Error('invalid input');
  }
  if (revision.scales.length > THEME_SCALE_PARITY_LIMITS.maxScalesPerRevision) {
    throw new Error('resource limit');
  }
  if (revision.themes.length > THEME_SCALE_PARITY_LIMITS.maxThemesPerRevision) {
    throw new Error('resource limit');
  }

  const scales = new Map<string, NormalizedScale>();
  for (const scale of revision.scales) {
    if (!isObject(scale) || !Array.isArray(scale.tokens)) {
      throw new Error('invalid scale');
    }
    checkLabel(scale.name);
    if (scales.has(scale.name)) throw new Error('duplicate scale');
    if (scale.tokens.length > THEME_SCALE_PARITY_LIMITS.maxTokensPerScale) {
      throw new Error('resource limit');
    }
    const location = checkLocation(scale.location, checkLabel);
    const seenKeys = new Set<string>();
    const tokens: string[] = [];
    for (const key of scale.tokens) {
      checkLabel(key);
      if (seenKeys.has(key)) throw new Error('duplicate scale token');
      seenKeys.add(key);
      tokens.push(key);
    }
    scales.set(scale.name, { name: scale.name, tokens, location });
  }

  const themes = new Map<string, NormalizedTheme>();
  let totalTokens = 0;
  for (const theme of revision.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens)) {
      throw new Error('invalid theme');
    }
    checkLabel(theme.name);
    checkLabel(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    if (theme.tokens.length > THEME_SCALE_PARITY_LIMITS.maxTokensPerTheme) {
      throw new Error('resource limit');
    }
    totalTokens += theme.tokens.length;
    if (totalTokens > THEME_SCALE_PARITY_LIMITS.maxTotalTokensPerRevision) {
      throw new Error('resource limit');
    }
    const tokens = new Map<string, NormalizedToken>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      checkLabel(token.key);
      if (tokens.has(token.key)) throw new Error('duplicate token');
      if (token.alias !== undefined) checkLabel(token.alias);
      if (token.unit !== undefined) checkLabel(token.unit);
      if (token.value !== undefined) {
        if (typeof token.value !== 'number' || !Number.isFinite(token.value)) {
          throw new Error('invalid dimension value');
        }
      }
      const location = checkLocation(token.location, checkLabel);
      tokens.set(token.key, {
        ...(token.value !== undefined ? { value: token.value } : {}),
        ...(token.unit !== undefined ? { unit: token.unit } : {}),
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        location,
      });
    }
    themes.set(theme.name, {
      name: theme.name,
      file: theme.file,
      complete: theme.complete,
      tokens,
    });
  }

  return { scales, themes };
}

function sameScaleDefinition(a: NormalizedScale, b: NormalizedScale): boolean {
  if (a.tokens.length !== b.tokens.length) return false;
  for (let i = 0; i < a.tokens.length; i++) {
    if (a.tokens[i] !== b.tokens[i]) return false;
  }
  return true;
}

function resolveEndpoint(
  theme: NormalizedTheme,
  key: string,
  budget: { steps: number },
): EndpointResolution {
  const visited = new Set<string>();
  let reference = key;
  let lastLocation: ThemeScaleSourceLocation | undefined;

  while (true) {
    if (++budget.steps > THEME_SCALE_PARITY_LIMITS.maxResolutionSteps) {
      throw new Error('resource limit');
    }
    if (visited.has(reference)) {
      return {
        ok: false,
        code: 'unresolved-alias',
        reference,
        ...(lastLocation !== undefined ? { location: cloneLocation(lastLocation) } : {}),
      };
    }
    const token = theme.tokens.get(reference);
    if (!token) {
      return {
        ok: false,
        code: visited.size === 0 ? 'missing-token' : 'unresolved-alias',
        reference,
        ...(lastLocation !== undefined ? { location: cloneLocation(lastLocation) } : {}),
      };
    }
    visited.add(reference);
    lastLocation = token.location;
    if (token.alias !== undefined) {
      reference = token.alias;
      continue;
    }
    if (token.value === undefined) {
      return {
        ok: false,
        code: 'unresolved-alias',
        reference,
        location: cloneLocation(token.location),
      };
    }
    if (token.unit === undefined) {
      return {
        ok: false,
        code: 'missing-unit',
        reference,
        location: cloneLocation(token.location),
      };
    }
    return {
      ok: true,
      endpoint: {
        key,
        terminalKey: reference,
        value: token.value,
        unit: token.unit,
        location: cloneLocation(token.location),
      },
    };
  }
}

function resolvePair(
  scaleName: string,
  themeName: string,
  beforeTheme: NormalizedTheme,
  afterTheme: NormalizedTheme,
  lowerKey: string,
  upperKey: string,
  budget: { steps: number },
): ResolvedPair {
  const beforeLower = resolveEndpoint(beforeTheme, lowerKey, budget);
  const beforeUpper = resolveEndpoint(beforeTheme, upperKey, budget);
  const afterLower = resolveEndpoint(afterTheme, lowerKey, budget);
  const afterUpper = resolveEndpoint(afterTheme, upperKey, budget);

  const failures: ThemeScaleUnassessedDiagnostic[] = [];
  const checks: ReadonlyArray<{
    side: 'before' | 'after';
    tokenKey: string;
    res: EndpointResolution;
  }> = [
    { side: 'before', tokenKey: lowerKey, res: beforeLower },
    { side: 'before', tokenKey: upperKey, res: beforeUpper },
    { side: 'after', tokenKey: lowerKey, res: afterLower },
    { side: 'after', tokenKey: upperKey, res: afterUpper },
  ];
  for (const { side, tokenKey, res } of checks) {
    if (!res.ok) {
      failures.push({
        code: res.code,
        scale: scaleName,
        theme: themeName,
        lowerKey,
        upperKey,
        side,
        tokenKey,
        ...(res.reference !== undefined ? { reference: res.reference } : {}),
        ...(res.location !== undefined ? { location: res.location } : {}),
      });
    }
  }
  if (failures.length > 0) {
    return { ok: false, diagnostics: failures };
  }
  if (!beforeLower.ok || !beforeUpper.ok || !afterLower.ok || !afterUpper.ok) {
    return { ok: false, diagnostics: failures };
  }

  const unit = beforeLower.endpoint.unit;
  if (
    beforeUpper.endpoint.unit !== unit ||
    afterLower.endpoint.unit !== unit ||
    afterUpper.endpoint.unit !== unit
  ) {
    return {
      ok: false,
      diagnostics: [
        {
          code: 'incompatible-units',
          scale: scaleName,
          theme: themeName,
          lowerKey,
          upperKey,
          side:
            beforeUpper.endpoint.unit !== unit
              ? 'before'
              : afterLower.endpoint.unit !== afterUpper.endpoint.unit
                ? 'after'
                : 'both',
          location: cloneLocation(afterUpper.endpoint.location),
        },
      ],
    };
  }

  return {
    ok: true,
    before: {
      lower: beforeLower.endpoint,
      upper: beforeUpper.endpoint,
      relation: relationOf(beforeLower.endpoint.value, beforeUpper.endpoint.value),
      delta: beforeUpper.endpoint.value - beforeLower.endpoint.value,
    },
    after: {
      lower: afterLower.endpoint,
      upper: afterUpper.endpoint,
      relation: relationOf(afterLower.endpoint.value, afterUpper.endpoint.value),
      delta: afterUpper.endpoint.value - afterLower.endpoint.value,
    },
  };
}

export function detectThemeScaleParityDrift(input: ThemeScaleParityInput): ThemeScaleParityResult {
  if (!isObject(input) || !isObject(input.before) || !isObject(input.after)) {
    throw new Error('invalid input');
  }
  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > THEME_SCALE_PARITY_LIMITS.maxLabelLength
    ) {
      throw new Error('invalid label');
    }
    characters += value.length;
    if (characters > THEME_SCALE_PARITY_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  }

  checkLabel(input.referenceTheme);
  const referenceThemeName = input.referenceTheme;
  const before = buildRevision(input.before, checkLabel);
  const after = buildRevision(input.after, checkLabel);

  const scaleNames = [...new Set([...before.scales.keys(), ...after.scales.keys()])].sort(
    compareStrings,
  );
  const themeNames = [...new Set([...before.themes.keys(), ...after.themes.keys()])].sort(
    compareStrings,
  );

  const mismatches: ThemeScaleParityMismatch[] = [];
  const unassessed: ThemeScaleUnassessedDiagnostic[] = [];
  const budget = { steps: 0 };

  for (const scaleName of scaleNames) {
    const beforeScale = before.scales.get(scaleName);
    const afterScale = after.scales.get(scaleName);
    if (!beforeScale || !afterScale) {
      const present = beforeScale ?? afterScale!;
      unassessed.push({
        code: 'changed-scale-definition',
        scale: scaleName,
        side: beforeScale ? 'before' : 'after',
        location: cloneLocation(present.location),
      });
      continue;
    }
    if (!sameScaleDefinition(beforeScale, afterScale)) {
      unassessed.push({
        code: 'changed-scale-definition',
        scale: scaleName,
        side: 'both',
        location: cloneLocation(afterScale.location),
      });
      continue;
    }
    if (beforeScale.tokens.length < 2) continue;

    const beforeRefTheme = before.themes.get(referenceThemeName);
    const afterRefTheme = after.themes.get(referenceThemeName);
    if (!beforeRefTheme || !afterRefTheme || !beforeRefTheme.complete || !afterRefTheme.complete) {
      const side: 'before' | 'after' | 'both' =
        (!beforeRefTheme || !beforeRefTheme.complete) && (!afterRefTheme || !afterRefTheme.complete)
          ? 'both'
          : !beforeRefTheme || !beforeRefTheme.complete
            ? 'before'
            : 'after';
      const locationSource = beforeRefTheme?.file ?? afterRefTheme?.file;
      unassessed.push({
        code: 'missing-reference-theme',
        scale: scaleName,
        theme: referenceThemeName,
        side,
        ...(locationSource !== undefined ? { location: { file: locationSource, line: 1 } } : {}),
      });
      continue;
    }

    const activeThemes: NormalizedTheme[] = [];
    for (const themeName of themeNames) {
      if (themeName === referenceThemeName) continue;
      const beforeTheme = before.themes.get(themeName);
      const afterTheme = after.themes.get(themeName);
      if (!beforeTheme || !afterTheme || !beforeTheme.complete || !afterTheme.complete) {
        const side: 'before' | 'after' | 'both' =
          (!beforeTheme || !beforeTheme.complete) && (!afterTheme || !afterTheme.complete)
            ? 'both'
            : !beforeTheme || !beforeTheme.complete
              ? 'before'
              : 'after';
        const locationSource = beforeTheme?.file ?? afterTheme?.file;
        unassessed.push({
          code: 'incomplete-theme',
          scale: scaleName,
          theme: themeName,
          side,
          ...(locationSource !== undefined ? { location: { file: locationSource, line: 1 } } : {}),
        });
        continue;
      }
      activeThemes.push(beforeTheme);
    }

    for (let i = 0; i < beforeScale.tokens.length - 1; i++) {
      const lowerKey = beforeScale.tokens[i]!;
      const upperKey = beforeScale.tokens[i + 1]!;

      const refPair = resolvePair(
        scaleName,
        referenceThemeName,
        beforeRefTheme,
        afterRefTheme,
        lowerKey,
        upperKey,
        budget,
      );
      if (!refPair.ok) {
        unassessed.push(...refPair.diagnostics);
        continue;
      }

      for (const beforeTheme of activeThemes) {
        const afterTheme = after.themes.get(beforeTheme.name)!;
        const themePair = resolvePair(
          scaleName,
          beforeTheme.name,
          beforeTheme,
          afterTheme,
          lowerKey,
          upperKey,
          budget,
        );
        if (!themePair.ok) {
          unassessed.push(...themePair.diagnostics);
          continue;
        }

        if (themePair.before.relation !== refPair.before.relation) {
          continue;
        }
        if (themePair.after.relation === refPair.after.relation) {
          continue;
        }

        const kind: ThemeScaleMismatchKind =
          themePair.after.relation === 'eq'
            ? 'equal'
            : refPair.after.relation === 'eq'
              ? 'diverged'
              : 'reversed';

        mismatches.push({
          code: 'theme-scale-order-mismatch',
          kind,
          scale: scaleName,
          referenceTheme: referenceThemeName,
          theme: beforeTheme.name,
          lowerKey,
          upperKey,
          scaleLocation: {
            before: cloneLocation(beforeScale.location),
            after: cloneLocation(afterScale.location),
          },
          before: {
            reference: refPair.before,
            theme: themePair.before,
          },
          after: {
            reference: refPair.after,
            theme: themePair.after,
          },
        });
      }
    }
  }

  mismatches.sort(
    (a, b) =>
      compareStrings(a.scale, b.scale) ||
      compareStrings(a.referenceTheme, b.referenceTheme) ||
      compareStrings(a.theme, b.theme) ||
      compareStrings(a.lowerKey, b.lowerKey) ||
      compareStrings(a.upperKey, b.upperKey),
  );
  unassessed.sort(
    (a, b) =>
      compareStrings(a.scale, b.scale) ||
      compareStrings(a.theme ?? '', b.theme ?? '') ||
      compareStrings(a.code, b.code) ||
      compareStrings(a.lowerKey ?? '', b.lowerKey ?? '') ||
      compareStrings(a.upperKey ?? '', b.upperKey ?? '') ||
      compareStrings(a.side ?? '', b.side ?? '') ||
      compareStrings(a.tokenKey ?? '', b.tokenKey ?? ''),
  );

  const omittedMismatches = Math.max(
    0,
    mismatches.length - THEME_SCALE_PARITY_LIMITS.maxOutputMismatches,
  );
  const omittedUnassessed = Math.max(
    0,
    unassessed.length - THEME_SCALE_PARITY_LIMITS.maxOutputUnassessed,
  );

  return {
    comparatorVersion: THEME_SCALE_PARITY_VERSION,
    mismatches: mismatches.slice(0, THEME_SCALE_PARITY_LIMITS.maxOutputMismatches),
    unassessed: unassessed.slice(0, THEME_SCALE_PARITY_LIMITS.maxOutputUnassessed),
    truncated: omittedMismatches > 0 || omittedUnassessed > 0,
    omittedMismatches,
    omittedUnassessed,
  };
}
