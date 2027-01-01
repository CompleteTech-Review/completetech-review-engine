/**
 * Internal offline comparison of normalized design token gradients for newly
 * reversed stop ordering within each theme.
 *
 * Returns `static_tool` observations containing token identifiers only.
 * Does not render gradients, capture screenshots, guess implicit browser
 * interpolation, or claim that visual tests ran.
 */
export const THEME_GRADIENT_STOP_ORDER_VERSION = '1.0.0';

export const THEME_GRADIENT_STOP_ORDER_LIMITS = {
  maxThemesPerRevision: 200,
  maxTokensPerTheme: 10_000,
  maxTotalTokensPerRevision: 20_000,
  maxGradientsPerTheme: 500,
  maxStopsPerGradient: 200,
  maxTotalStopsPerRevision: 20_000,
  maxLabelLength: 512,
  maxTotalCharacters: 1_000_000,
  maxAliasDepth: 32,
  maxResolutionSteps: 100_000,
  maxOutputObservations: 1_000,
  maxOutputUnassessed: 1_000,
} as const;

export interface ThemeGradientToken {
  readonly key: string;
  readonly value?: number;
  readonly unit?: string;
  readonly alias?: string;
}

export interface ThemeGradientStop {
  readonly key: string;
  readonly value?: number;
  readonly unit?: string;
  readonly alias?: string;
}

export interface ThemeGradientDefinition {
  readonly key: string;
  readonly stops: readonly ThemeGradientStop[];
}

export interface ThemeGradientTheme {
  readonly name: string;
  readonly complete: boolean;
  readonly tokens: readonly ThemeGradientToken[];
  readonly gradients: readonly ThemeGradientDefinition[];
}

export interface ThemeGradientSnapshot {
  readonly themes: readonly ThemeGradientTheme[];
}

export interface ThemeGradientStopOrderInput {
  readonly before: ThemeGradientSnapshot;
  readonly after: ThemeGradientSnapshot;
}

export interface ThemeGradientResolvedStop {
  readonly stopKey: string;
  readonly aliasPath: readonly string[];
  readonly terminalKey?: string;
  readonly value: number;
  readonly unit: string;
}

export interface ThemeGradientPairSnapshot {
  readonly lower: ThemeGradientResolvedStop;
  readonly upper: ThemeGradientResolvedStop;
  readonly delta: number;
}

export interface ThemeGradientStopOrderObservation {
  readonly code: 'gradient-stop-order-reversal';
  readonly evidenceLevel: 'static_tool';
  readonly visualTestingClaimed: false;
  readonly theme: string;
  readonly gradientKey: string;
  readonly lowerStopKey: string;
  readonly upperStopKey: string;
  readonly affectedAliasSources: readonly string[];
  readonly before: ThemeGradientPairSnapshot;
  readonly after: ThemeGradientPairSnapshot;
}

export type ThemeGradientStopOrderUnassessedCode =
  | 'incomplete-theme'
  | 'changed-gradient-definition'
  | 'missing-position'
  | 'missing-unit'
  | 'unresolved-reference'
  | 'alias-cycle'
  | 'resolution-depth-limit'
  | 'mixed-units';

export interface ThemeGradientStopOrderUnassessed {
  readonly code: ThemeGradientStopOrderUnassessedCode;
  readonly theme: string;
  readonly gradientKey?: string;
  readonly stopKey?: string;
  readonly lowerStopKey?: string;
  readonly upperStopKey?: string;
  readonly side?: 'before' | 'after' | 'both';
  readonly reference?: string;
  readonly aliasPath?: readonly string[];
}

export interface ThemeGradientStopOrderResult {
  readonly comparatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly visualTestingClaimed: false;
  readonly observations: readonly ThemeGradientStopOrderObservation[];
  readonly unassessed: readonly ThemeGradientStopOrderUnassessed[];
  readonly truncated: boolean;
  readonly omittedObservations: number;
  readonly omittedUnassessed: number;
}

interface NormalizedPosition {
  readonly value?: number;
  readonly unit?: string;
  readonly alias?: string;
}

interface NormalizedGradient {
  readonly key: string;
  readonly stops: readonly (NormalizedPosition & { readonly key: string })[];
}

interface NormalizedTheme {
  readonly name: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedPosition>;
  readonly gradients: Map<string, NormalizedGradient>;
}

type StopResolution =
  | { readonly ok: true; readonly stop: ThemeGradientResolvedStop }
  | {
      readonly ok: false;
      readonly code:
        | 'missing-position'
        | 'missing-unit'
        | 'unresolved-reference'
        | 'alias-cycle'
        | 'resolution-depth-limit';
      readonly reference?: string;
      readonly aliasPath?: readonly string[];
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePosition(
  raw: Record<string, unknown>,
  checkLabel: (value: unknown) => asserts value is string,
): NormalizedPosition {
  const hasAlias = raw.alias !== undefined;
  const hasValue = raw.value !== undefined;
  const hasUnit = raw.unit !== undefined;
  if (hasAlias && (hasValue || hasUnit)) {
    throw new Error('invalid position');
  }
  if (hasAlias) {
    checkLabel(raw.alias);
    return { alias: raw.alias };
  }
  if (hasValue) {
    if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) {
      throw new Error('invalid position value');
    }
  }
  if (hasUnit) {
    checkLabel(raw.unit);
  }
  return {
    ...(hasValue ? { value: raw.value as number } : {}),
    ...(hasUnit ? { unit: raw.unit as string } : {}),
  };
}

function buildSnapshot(
  snapshot: ThemeGradientSnapshot,
  checkLabel: (value: unknown) => asserts value is string,
): Map<string, NormalizedTheme> {
  if (!isObject(snapshot) || !Array.isArray(snapshot.themes)) {
    throw new Error('invalid input');
  }
  if (snapshot.themes.length > THEME_GRADIENT_STOP_ORDER_LIMITS.maxThemesPerRevision) {
    throw new Error('resource limit');
  }

  let totalTokens = 0;
  let totalStops = 0;
  const themes = new Map<string, NormalizedTheme>();

  for (const theme of snapshot.themes) {
    if (
      !isObject(theme) ||
      typeof theme.complete !== 'boolean' ||
      !Array.isArray(theme.tokens) ||
      !Array.isArray(theme.gradients)
    ) {
      throw new Error('invalid theme');
    }
    checkLabel(theme.name);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    if (theme.tokens.length > THEME_GRADIENT_STOP_ORDER_LIMITS.maxTokensPerTheme) {
      throw new Error('resource limit');
    }
    totalTokens += theme.tokens.length;
    if (totalTokens > THEME_GRADIENT_STOP_ORDER_LIMITS.maxTotalTokensPerRevision) {
      throw new Error('resource limit');
    }
    if (theme.gradients.length > THEME_GRADIENT_STOP_ORDER_LIMITS.maxGradientsPerTheme) {
      throw new Error('resource limit');
    }

    const tokens = new Map<string, NormalizedPosition>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      checkLabel(token.key);
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, normalizePosition(token, checkLabel));
    }

    const gradients = new Map<string, NormalizedGradient>();
    for (const gradient of theme.gradients) {
      if (!isObject(gradient) || !Array.isArray(gradient.stops)) {
        throw new Error('invalid gradient');
      }
      checkLabel(gradient.key);
      if (gradients.has(gradient.key)) throw new Error('duplicate gradient');
      if (gradient.stops.length > THEME_GRADIENT_STOP_ORDER_LIMITS.maxStopsPerGradient) {
        throw new Error('resource limit');
      }
      totalStops += gradient.stops.length;
      if (totalStops > THEME_GRADIENT_STOP_ORDER_LIMITS.maxTotalStopsPerRevision) {
        throw new Error('resource limit');
      }
      const seenStops = new Set<string>();
      const stops: (NormalizedPosition & { readonly key: string })[] = [];
      for (const stop of gradient.stops) {
        if (!isObject(stop)) throw new Error('invalid stop');
        checkLabel(stop.key);
        if (seenStops.has(stop.key)) throw new Error('duplicate stop');
        seenStops.add(stop.key);
        stops.push({ key: stop.key, ...normalizePosition(stop, checkLabel) });
      }
      gradients.set(gradient.key, { key: gradient.key, stops });
    }

    themes.set(theme.name, { name: theme.name, complete: theme.complete, tokens, gradients });
  }

  return themes;
}

function sameStopOrder(a: NormalizedGradient, b: NormalizedGradient): boolean {
  if (a.stops.length !== b.stops.length) return false;
  for (let i = 0; i < a.stops.length; i++) {
    if (a.stops[i]!.key !== b.stops[i]!.key) return false;
  }
  return true;
}

function resolveStop(
  theme: NormalizedTheme,
  stop: NormalizedPosition & { readonly key: string },
  budget: { steps: number },
): StopResolution {
  if (stop.alias === undefined) {
    if (stop.value === undefined) {
      return { ok: false, code: 'missing-position' };
    }
    if (stop.unit === undefined) {
      return { ok: false, code: 'missing-unit' };
    }
    return {
      ok: true,
      stop: {
        stopKey: stop.key,
        aliasPath: [],
        value: stop.value,
        unit: stop.unit,
      },
    };
  }

  const visited = new Set<string>();
  const aliasPath: string[] = [];
  let reference = stop.alias;

  while (true) {
    if (++budget.steps > THEME_GRADIENT_STOP_ORDER_LIMITS.maxResolutionSteps) {
      throw new Error('resource limit');
    }
    if (visited.has(reference)) {
      return { ok: false, code: 'alias-cycle', reference, aliasPath };
    }
    if (aliasPath.length >= THEME_GRADIENT_STOP_ORDER_LIMITS.maxAliasDepth) {
      return { ok: false, code: 'resolution-depth-limit', reference, aliasPath };
    }
    const token = theme.tokens.get(reference);
    if (!token) {
      return { ok: false, code: 'unresolved-reference', reference, aliasPath };
    }
    visited.add(reference);
    aliasPath.push(reference);
    if (token.alias !== undefined) {
      reference = token.alias;
      continue;
    }
    if (token.value === undefined) {
      return { ok: false, code: 'missing-position', reference, aliasPath };
    }
    if (token.unit === undefined) {
      return { ok: false, code: 'missing-unit', reference, aliasPath };
    }
    return {
      ok: true,
      stop: {
        stopKey: stop.key,
        aliasPath,
        terminalKey: reference,
        value: token.value,
        unit: token.unit,
      },
    };
  }
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function collectAffectedAliasSources(
  beforeLower: ThemeGradientResolvedStop,
  beforeUpper: ThemeGradientResolvedStop,
  afterLower: ThemeGradientResolvedStop,
  afterUpper: ThemeGradientResolvedStop,
): readonly string[] {
  const sources = new Set<string>();
  if (
    afterLower.terminalKey !== undefined &&
    (beforeLower.value !== afterLower.value ||
      beforeLower.terminalKey !== afterLower.terminalKey ||
      !sameStringArray(beforeLower.aliasPath, afterLower.aliasPath))
  ) {
    sources.add(afterLower.terminalKey);
  }
  if (
    afterUpper.terminalKey !== undefined &&
    (beforeUpper.value !== afterUpper.value ||
      beforeUpper.terminalKey !== afterUpper.terminalKey ||
      !sameStringArray(beforeUpper.aliasPath, afterUpper.aliasPath))
  ) {
    sources.add(afterUpper.terminalKey);
  }
  return [...sources].sort(compareStrings);
}

/**
 * Compare normalized design token gradients between two snapshots to detect
 * newly reversed stop ordering within each complete theme.
 */
export function compareThemeGradientStopOrder(
  input: ThemeGradientStopOrderInput,
): ThemeGradientStopOrderResult {
  if (!isObject(input) || !isObject(input.before) || !isObject(input.after)) {
    throw new Error('invalid input');
  }

  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > THEME_GRADIENT_STOP_ORDER_LIMITS.maxLabelLength
    ) {
      throw new Error('invalid label');
    }
    characters += value.length;
    if (characters > THEME_GRADIENT_STOP_ORDER_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  }

  const beforeThemes = buildSnapshot(input.before, checkLabel);
  const afterThemes = buildSnapshot(input.after, checkLabel);
  const themeNames = [...new Set([...beforeThemes.keys(), ...afterThemes.keys()])].sort(
    compareStrings,
  );

  const observations: ThemeGradientStopOrderObservation[] = [];
  const unassessed: ThemeGradientStopOrderUnassessed[] = [];
  const budget = { steps: 0 };

  for (const themeName of themeNames) {
    const beforeTheme = beforeThemes.get(themeName);
    const afterTheme = afterThemes.get(themeName);
    if (!beforeTheme || !afterTheme || !beforeTheme.complete || !afterTheme.complete) {
      const side: 'before' | 'after' | 'both' =
        (!beforeTheme || !beforeTheme.complete) && (!afterTheme || !afterTheme.complete)
          ? 'both'
          : !beforeTheme || !beforeTheme.complete
            ? 'before'
            : 'after';
      unassessed.push({ code: 'incomplete-theme', theme: themeName, side });
      continue;
    }

    const gradientKeys = [
      ...new Set([...beforeTheme.gradients.keys(), ...afterTheme.gradients.keys()]),
    ].sort(compareStrings);

    for (const gradientKey of gradientKeys) {
      const beforeGradient = beforeTheme.gradients.get(gradientKey);
      const afterGradient = afterTheme.gradients.get(gradientKey);
      if (!beforeGradient || !afterGradient) {
        unassessed.push({
          code: 'changed-gradient-definition',
          theme: themeName,
          gradientKey,
          side: beforeGradient ? 'before' : 'after',
        });
        continue;
      }
      if (!sameStopOrder(beforeGradient, afterGradient)) {
        unassessed.push({
          code: 'changed-gradient-definition',
          theme: themeName,
          gradientKey,
          side: 'both',
        });
        continue;
      }
      if (beforeGradient.stops.length < 2) continue;

      for (let i = 0; i < beforeGradient.stops.length - 1; i++) {
        const beforeLower = resolveStop(beforeTheme, beforeGradient.stops[i]!, budget);
        const beforeUpper = resolveStop(beforeTheme, beforeGradient.stops[i + 1]!, budget);
        const afterLower = resolveStop(afterTheme, afterGradient.stops[i]!, budget);
        const afterUpper = resolveStop(afterTheme, afterGradient.stops[i + 1]!, budget);

        const lowerStopKey = beforeGradient.stops[i]!.key;
        const upperStopKey = beforeGradient.stops[i + 1]!.key;

        const checks: ReadonlyArray<{
          readonly side: 'before' | 'after';
          readonly stopKey: string;
          readonly res: StopResolution;
        }> = [
          { side: 'before', stopKey: lowerStopKey, res: beforeLower },
          { side: 'before', stopKey: upperStopKey, res: beforeUpper },
          { side: 'after', stopKey: lowerStopKey, res: afterLower },
          { side: 'after', stopKey: upperStopKey, res: afterUpper },
        ];

        const failures: ThemeGradientStopOrderUnassessed[] = [];
        for (const { side, stopKey, res } of checks) {
          if (!res.ok) {
            failures.push({
              code: res.code,
              theme: themeName,
              gradientKey,
              stopKey,
              lowerStopKey,
              upperStopKey,
              side,
              ...(res.reference !== undefined ? { reference: res.reference } : {}),
              ...(res.aliasPath !== undefined ? { aliasPath: res.aliasPath } : {}),
            });
          }
        }
        if (failures.length > 0) {
          unassessed.push(...failures);
          continue;
        }

        if (!beforeLower.ok || !beforeUpper.ok || !afterLower.ok || !afterUpper.ok) {
          continue;
        }

        const unit = beforeLower.stop.unit;
        if (
          beforeUpper.stop.unit !== unit ||
          afterLower.stop.unit !== unit ||
          afterUpper.stop.unit !== unit
        ) {
          unassessed.push({
            code: 'mixed-units',
            theme: themeName,
            gradientKey,
            lowerStopKey,
            upperStopKey,
            side:
              beforeUpper.stop.unit !== unit
                ? 'before'
                : afterLower.stop.unit !== afterUpper.stop.unit
                  ? 'after'
                  : 'both',
          });
          continue;
        }

        // Preserve equal positions used for hard transitions; ignore preexisting reversals.
        if (beforeLower.stop.value > beforeUpper.stop.value) continue;

        if (afterLower.stop.value > afterUpper.stop.value) {
          observations.push({
            code: 'gradient-stop-order-reversal',
            evidenceLevel: 'static_tool',
            visualTestingClaimed: false,
            theme: themeName,
            gradientKey,
            lowerStopKey,
            upperStopKey,
            affectedAliasSources: collectAffectedAliasSources(
              beforeLower.stop,
              beforeUpper.stop,
              afterLower.stop,
              afterUpper.stop,
            ),
            before: {
              lower: beforeLower.stop,
              upper: beforeUpper.stop,
              delta: beforeUpper.stop.value - beforeLower.stop.value,
            },
            after: {
              lower: afterLower.stop,
              upper: afterUpper.stop,
              delta: afterUpper.stop.value - afterLower.stop.value,
            },
          });
        }
      }
    }
  }

  observations.sort(
    (a, b) =>
      compareStrings(a.theme, b.theme) ||
      compareStrings(a.gradientKey, b.gradientKey) ||
      compareStrings(a.lowerStopKey, b.lowerStopKey) ||
      compareStrings(a.upperStopKey, b.upperStopKey),
  );
  unassessed.sort(
    (a, b) =>
      compareStrings(a.theme, b.theme) ||
      compareStrings(a.gradientKey ?? '', b.gradientKey ?? '') ||
      compareStrings(a.code, b.code) ||
      compareStrings(a.lowerStopKey ?? '', b.lowerStopKey ?? '') ||
      compareStrings(a.upperStopKey ?? '', b.upperStopKey ?? '') ||
      compareStrings(a.side ?? '', b.side ?? '') ||
      compareStrings(a.stopKey ?? '', b.stopKey ?? ''),
  );

  const omittedObservations = Math.max(
    0,
    observations.length - THEME_GRADIENT_STOP_ORDER_LIMITS.maxOutputObservations,
  );
  const omittedUnassessed = Math.max(
    0,
    unassessed.length - THEME_GRADIENT_STOP_ORDER_LIMITS.maxOutputUnassessed,
  );

  return {
    comparatorVersion: THEME_GRADIENT_STOP_ORDER_VERSION,
    evidenceLevel: 'static_tool',
    visualTestingClaimed: false,
    observations: observations.slice(0, THEME_GRADIENT_STOP_ORDER_LIMITS.maxOutputObservations),
    unassessed: unassessed.slice(0, THEME_GRADIENT_STOP_ORDER_LIMITS.maxOutputUnassessed),
    truncated: omittedObservations > 0 || omittedUnassessed > 0,
    omittedObservations,
    omittedUnassessed,
  };
}
