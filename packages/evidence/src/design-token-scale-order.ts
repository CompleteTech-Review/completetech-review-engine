/** Offline detection of ordering reversals in explicitly ordered design token scales. */
export const DESIGN_TOKEN_SCALE_ORDER_VERSION = '1.0.0';

export const DESIGN_TOKEN_SCALE_ORDER_LIMITS = {
  maxScalesPerRevision: 200,
  maxTokensPerScale: 500,
  maxThemesPerRevision: 200,
  maxTokensPerTheme: 10_000,
  maxTotalTokensPerRevision: 20_000,
  maxLabelLength: 512,
  maxTotalCharacters: 1_000_000,
  maxResolutionSteps: 100_000,
  maxOutputReversals: 1_000,
  maxOutputUnassessed: 1_000,
} as const;

export interface DesignTokenScaleSourceLocation {
  readonly file: string;
  readonly line: number;
}

export interface DesignTokenScaleToken {
  readonly key: string;
  readonly value?: number;
  readonly unit?: string;
  readonly alias?: string;
  readonly location: DesignTokenScaleSourceLocation;
}

export interface DesignTokenScaleTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenScaleToken[];
}

export interface DesignTokenScaleDefinition {
  readonly name: string;
  readonly tokens: readonly string[];
  readonly location: DesignTokenScaleSourceLocation;
}

export interface DesignTokenScaleRevision {
  readonly scales: readonly DesignTokenScaleDefinition[];
  readonly themes: readonly DesignTokenScaleTheme[];
}

export interface DesignTokenScaleOrderInput {
  readonly before: DesignTokenScaleRevision;
  readonly after: DesignTokenScaleRevision;
}

export interface DesignTokenScaleResolvedEndpoint {
  readonly key: string;
  readonly terminalKey: string;
  readonly value: number;
  readonly unit: string;
  readonly location: DesignTokenScaleSourceLocation;
}

export interface DesignTokenScalePairSnapshot {
  readonly lower: DesignTokenScaleResolvedEndpoint;
  readonly upper: DesignTokenScaleResolvedEndpoint;
  readonly delta: number;
}

export type DesignTokenScaleReversalKind = 'equal' | 'reversed';

export interface DesignTokenScaleReversalDiagnostic {
  readonly code: 'scale-order-reversal';
  readonly kind: DesignTokenScaleReversalKind;
  readonly scale: string;
  readonly theme: string;
  readonly lowerKey: string;
  readonly upperKey: string;
  readonly scaleLocation: {
    readonly before: DesignTokenScaleSourceLocation;
    readonly after: DesignTokenScaleSourceLocation;
  };
  readonly before: DesignTokenScalePairSnapshot;
  readonly after: DesignTokenScalePairSnapshot;
}

export type DesignTokenScaleUnassessedCode =
  | 'changed-scale-definition'
  | 'incomplete-theme'
  | 'unresolved-alias'
  | 'missing-unit'
  | 'incompatible-units';

export interface DesignTokenScaleUnassessedDiagnostic {
  readonly code: DesignTokenScaleUnassessedCode;
  readonly scale: string;
  readonly theme?: string;
  readonly lowerKey?: string;
  readonly upperKey?: string;
  readonly side?: 'before' | 'after' | 'both';
  readonly tokenKey?: string;
  readonly reference?: string;
  readonly location?: DesignTokenScaleSourceLocation;
}

export interface DesignTokenScaleOrderResult {
  readonly comparatorVersion: string;
  readonly reversals: readonly DesignTokenScaleReversalDiagnostic[];
  readonly unassessed: readonly DesignTokenScaleUnassessedDiagnostic[];
  readonly truncated: boolean;
  readonly omittedReversals: number;
  readonly omittedUnassessed: number;
}

interface NormalizedToken {
  readonly value?: number;
  readonly unit?: string;
  readonly alias?: string;
  readonly location: DesignTokenScaleSourceLocation;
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
  readonly location: DesignTokenScaleSourceLocation;
}

interface NormalizedRevision {
  readonly scales: Map<string, NormalizedScale>;
  readonly themes: Map<string, NormalizedTheme>;
}

type EndpointResolution =
  | { readonly ok: true; readonly endpoint: DesignTokenScaleResolvedEndpoint }
  | {
      readonly ok: false;
      readonly code: 'unresolved-alias' | 'missing-unit';
      readonly reference?: string;
      readonly location?: DesignTokenScaleSourceLocation;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cloneLocation(location: DesignTokenScaleSourceLocation): DesignTokenScaleSourceLocation {
  return { file: location.file, line: location.line };
}

function checkLocation(
  value: unknown,
  checkLabel: (input: unknown) => asserts input is string,
): DesignTokenScaleSourceLocation {
  if (!isObject(value)) throw new Error('invalid location');
  checkLabel(value.file);
  if (typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 1) {
    throw new Error('invalid line');
  }
  return { file: value.file, line: value.line };
}

function buildRevision(
  revision: DesignTokenScaleRevision,
  checkLabel: (input: unknown) => asserts input is string,
): NormalizedRevision {
  if (!isObject(revision) || !Array.isArray(revision.scales) || !Array.isArray(revision.themes)) {
    throw new Error('invalid input');
  }
  if (revision.scales.length > DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxScalesPerRevision) {
    throw new Error('resource limit');
  }
  if (revision.themes.length > DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxThemesPerRevision) {
    throw new Error('resource limit');
  }

  const scales = new Map<string, NormalizedScale>();
  for (const scale of revision.scales) {
    if (!isObject(scale) || !Array.isArray(scale.tokens)) {
      throw new Error('invalid scale');
    }
    checkLabel(scale.name);
    if (scales.has(scale.name)) throw new Error('duplicate scale');
    if (scale.tokens.length > DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxTokensPerScale) {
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
    if (theme.tokens.length > DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxTokensPerTheme) {
      throw new Error('resource limit');
    }
    totalTokens += theme.tokens.length;
    if (totalTokens > DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxTotalTokensPerRevision) {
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
  let lastLocation: DesignTokenScaleSourceLocation | undefined;

  while (true) {
    if (++budget.steps > DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxResolutionSteps) {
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
        code: 'unresolved-alias',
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

export function detectDesignTokenScaleReversals(
  input: DesignTokenScaleOrderInput,
): DesignTokenScaleOrderResult {
  if (!isObject(input) || !isObject(input.before) || !isObject(input.after)) {
    throw new Error('invalid input');
  }
  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxLabelLength
    ) {
      throw new Error('invalid label');
    }
    characters += value.length;
    if (characters > DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  }

  const before = buildRevision(input.before, checkLabel);
  const after = buildRevision(input.after, checkLabel);

  const scaleNames = [...new Set([...before.scales.keys(), ...after.scales.keys()])].sort(
    compareStrings,
  );
  const themeNames = [...new Set([...before.themes.keys(), ...after.themes.keys()])].sort(
    compareStrings,
  );

  const reversals: DesignTokenScaleReversalDiagnostic[] = [];
  const unassessed: DesignTokenScaleUnassessedDiagnostic[] = [];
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

    for (const themeName of themeNames) {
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

      for (let i = 0; i < beforeScale.tokens.length - 1; i++) {
        const lowerKey = beforeScale.tokens[i]!;
        const upperKey = beforeScale.tokens[i + 1]!;

        const beforeLower = resolveEndpoint(beforeTheme, lowerKey, budget);
        const beforeUpper = resolveEndpoint(beforeTheme, upperKey, budget);
        const afterLower = resolveEndpoint(afterTheme, lowerKey, budget);
        const afterUpper = resolveEndpoint(afterTheme, upperKey, budget);

        const failures: DesignTokenScaleUnassessedDiagnostic[] = [];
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
          unassessed.push(...failures);
          continue;
        }

        if (!beforeLower.ok || !beforeUpper.ok || !afterLower.ok || !afterUpper.ok) {
          continue;
        }

        const unit = beforeLower.endpoint.unit;
        if (
          beforeUpper.endpoint.unit !== unit ||
          afterLower.endpoint.unit !== unit ||
          afterUpper.endpoint.unit !== unit
        ) {
          unassessed.push({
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
          });
          continue;
        }

        if (!(beforeLower.endpoint.value < beforeUpper.endpoint.value)) {
          continue;
        }

        if (afterLower.endpoint.value >= afterUpper.endpoint.value) {
          const kind: DesignTokenScaleReversalKind =
            afterLower.endpoint.value === afterUpper.endpoint.value ? 'equal' : 'reversed';
          reversals.push({
            code: 'scale-order-reversal',
            kind,
            scale: scaleName,
            theme: themeName,
            lowerKey,
            upperKey,
            scaleLocation: {
              before: cloneLocation(beforeScale.location),
              after: cloneLocation(afterScale.location),
            },
            before: {
              lower: beforeLower.endpoint,
              upper: beforeUpper.endpoint,
              delta: beforeUpper.endpoint.value - beforeLower.endpoint.value,
            },
            after: {
              lower: afterLower.endpoint,
              upper: afterUpper.endpoint,
              delta: afterUpper.endpoint.value - afterLower.endpoint.value,
            },
          });
        }
      }
    }
  }

  reversals.sort(
    (a, b) =>
      compareStrings(a.scale, b.scale) ||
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

  const omittedReversals = Math.max(
    0,
    reversals.length - DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxOutputReversals,
  );
  const omittedUnassessed = Math.max(
    0,
    unassessed.length - DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxOutputUnassessed,
  );

  return {
    comparatorVersion: DESIGN_TOKEN_SCALE_ORDER_VERSION,
    reversals: reversals.slice(0, DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxOutputReversals),
    unassessed: unassessed.slice(0, DESIGN_TOKEN_SCALE_ORDER_LIMITS.maxOutputUnassessed),
    truncated: omittedReversals > 0 || omittedUnassessed > 0,
    omittedReversals,
    omittedUnassessed,
  };
}
