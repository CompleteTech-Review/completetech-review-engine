/** Offline comparison of resolved typography observations against caller-declared ratio floors. */
export const TYPOGRAPHY_TOKEN_FIT_VERSION = '1.0.0';

const MAX_OBSERVATIONS = 5_000;
const MAX_THEMES = 500;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_MAGNITUDE = 1_000_000_000;
const MIN_MAGNITUDE = 1e-9;

export interface TypographySourceEvidence {
  readonly file: string;
  readonly line: number;
}

export type TypographyMeasure =
  | { readonly value: number; readonly unit: string; readonly source: TypographySourceEvidence }
  | { readonly alias: string; readonly source: TypographySourceEvidence };

export interface TypographyTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
}

export interface TypographyStyleObservation {
  readonly id: string;
  readonly theme: string;
  readonly style: string;
  readonly minimumRatio: number;
  readonly fontSize: TypographyMeasure;
  readonly lineHeight: TypographyMeasure;
}

export interface TypographySnapshot {
  readonly themes: readonly TypographyTheme[];
  readonly observations: readonly TypographyStyleObservation[];
}

export interface TypographyTokenFitInput {
  readonly before: TypographySnapshot;
  readonly after: TypographySnapshot;
}

export interface TypographyFitRegression {
  readonly code: 'minimum-line-height-regressed';
  readonly id: string;
  readonly theme: string;
  readonly style: string;
  readonly minimumRatio: number;
  readonly beforeRatio: number;
  readonly afterRatio: number;
  readonly before: { readonly fontSize: TypographyMeasure; readonly lineHeight: TypographyMeasure };
  readonly after: { readonly fontSize: TypographyMeasure; readonly lineHeight: TypographyMeasure };
}

export type TypographyUnresolvedCode =
  'unknown-theme' | 'incomplete-theme' | 'unresolved-alias' | 'mixed-units' | 'invalid-measure';

export interface TypographyUnresolved {
  readonly code: TypographyUnresolvedCode;
  readonly side: 'before' | 'after';
  readonly id: string;
  readonly theme: string;
  readonly style: string;
  readonly evidence?: TypographySourceEvidence;
}

export interface TypographyTokenFitResult {
  readonly comparatorVersion: string;
  readonly regressions: readonly TypographyFitRegression[];
  readonly unresolved: readonly TypographyUnresolved[];
  readonly incompleteThemes: readonly {
    readonly side: 'before' | 'after';
    readonly theme: string;
    readonly file: string;
  }[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function ratio(
  observation: TypographyStyleObservation,
): { value: number } | { code: TypographyUnresolvedCode; evidence: TypographySourceEvidence } {
  const { fontSize, lineHeight } = observation;
  if (!isObject(fontSize) || !isObject(lineHeight))
    return { code: 'invalid-measure', evidence: observation.fontSize?.source };
  if ('alias' in fontSize) return { code: 'unresolved-alias', evidence: fontSize.source };
  if ('alias' in lineHeight) return { code: 'unresolved-alias', evidence: lineHeight.source };
  if (fontSize.unit === 'unitless' || lineHeight.unit === 'unitless') {
    if (fontSize.unit !== 'unitless' && lineHeight.unit === 'unitless') {
      const value = lineHeight.value;
      return validMagnitude(value)
        ? { value }
        : { code: 'invalid-measure', evidence: lineHeight.source };
    }
    return { code: 'mixed-units', evidence: lineHeight.source };
  }
  if (fontSize.unit !== lineHeight.unit)
    return { code: 'mixed-units', evidence: lineHeight.source };
  if (
    !validMagnitude(fontSize.value) ||
    !validMagnitude(lineHeight.value) ||
    fontSize.value === 0
  ) {
    return { code: 'invalid-measure', evidence: fontSize.source };
  }
  return { value: lineHeight.value / fontSize.value };
}

function validMagnitude(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_MAGNITUDE &&
    value <= MAX_MAGNITUDE
  );
}

export function compareTypographyTokenFit(
  input: TypographyTokenFitInput,
): TypographyTokenFitResult {
  if (!isObject(input) || !isObject(input.before) || !isObject(input.after))
    throw new Error('invalid input');
  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH)
      throw new Error('invalid label');
    characters += value.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
  }
  const snapshots = { before: input.before, after: input.after };
  const themeMaps = new Map<'before' | 'after', Map<string, TypographyTheme>>();
  const observationMaps = new Map<'before' | 'after', Map<string, TypographyStyleObservation>>();
  const incompleteThemes: { side: 'before' | 'after'; theme: string; file: string }[] = [];
  for (const side of ['before', 'after'] as const) {
    const snapshot = snapshots[side];
    if (
      !Array.isArray(snapshot.themes) ||
      snapshot.themes.length > MAX_THEMES ||
      !Array.isArray(snapshot.observations) ||
      snapshot.observations.length > MAX_OBSERVATIONS
    )
      throw new Error('invalid input');
    const themes = new Map<string, TypographyTheme>();
    for (const theme of snapshot.themes) {
      if (!isObject(theme) || typeof theme.complete !== 'boolean') throw new Error('invalid theme');
      checkLabel(theme.name);
      checkLabel(theme.file);
      if (themes.has(theme.name)) throw new Error('duplicate theme');
      themes.set(theme.name, theme as unknown as TypographyTheme);
      if (!theme.complete) incompleteThemes.push({ side, theme: theme.name, file: theme.file });
    }
    const observations = new Map<string, TypographyStyleObservation>();
    for (const observation of snapshot.observations) {
      if (!isObject(observation)) throw new Error('invalid observation');
      checkLabel(observation.id);
      checkLabel(observation.theme);
      checkLabel(observation.style);
      if (observations.has(observation.id)) throw new Error('duplicate observation identity');
      if (
        typeof observation.minimumRatio !== 'number' ||
        !Number.isFinite(observation.minimumRatio) ||
        observation.minimumRatio <= 0 ||
        observation.minimumRatio > MAX_MAGNITUDE
      )
        throw new Error('invalid minimum ratio');
      for (const measure of [observation.fontSize, observation.lineHeight]) {
        if (!isObject(measure) || !isObject(measure.source)) throw new Error('invalid measure');
        checkLabel(measure.source.file);
        if (
          typeof measure.source.line !== 'number' ||
          !Number.isSafeInteger(measure.source.line) ||
          measure.source.line < 1
        )
          throw new Error('invalid source line');
        if ('alias' in measure) checkLabel(measure.alias);
        else {
          if (!validMagnitude(measure.value)) throw new Error('invalid measure');
          checkLabel(measure.unit);
        }
      }
      observations.set(observation.id, observation as unknown as TypographyStyleObservation);
    }
    themeMaps.set(side, themes);
    observationMaps.set(side, observations);
  }
  const unresolved: TypographyUnresolved[] = [];
  const resolved = new Map<'before' | 'after', Map<string, number>>();
  for (const side of ['before', 'after'] as const) {
    const values = new Map<string, number>();
    for (const observation of observationMaps.get(side)!.values()) {
      const theme = themeMaps.get(side)!.get(observation.theme);
      let issue: TypographyUnresolved | undefined;
      if (!theme)
        issue = {
          code: 'unknown-theme',
          side,
          id: observation.id,
          theme: observation.theme,
          style: observation.style,
        };
      else if (!theme.complete)
        issue = {
          code: 'incomplete-theme',
          side,
          id: observation.id,
          theme: observation.theme,
          style: observation.style,
        };
      else {
        const measured = ratio(observation);
        if ('code' in measured)
          issue = {
            code: measured.code,
            side,
            id: observation.id,
            theme: observation.theme,
            style: observation.style,
            evidence: measured.evidence,
          };
        else values.set(observation.id, measured.value);
      }
      if (issue) unresolved.push(issue);
    }
    resolved.set(side, values);
  }
  const regressions: TypographyFitRegression[] = [];
  for (const [id, current] of observationMaps.get('after')!) {
    const previous = observationMaps.get('before')!.get(id);
    if (
      !previous ||
      previous.theme !== current.theme ||
      previous.style !== current.style ||
      previous.minimumRatio !== current.minimumRatio
    )
      continue;
    const beforeRatio = resolved.get('before')!.get(id);
    const afterRatio = resolved.get('after')!.get(id);
    if (
      beforeRatio !== undefined &&
      afterRatio !== undefined &&
      beforeRatio >= previous.minimumRatio &&
      afterRatio < current.minimumRatio
    ) {
      regressions.push({
        code: 'minimum-line-height-regressed',
        id,
        theme: current.theme,
        style: current.style,
        minimumRatio: current.minimumRatio,
        beforeRatio,
        afterRatio,
        before: { fontSize: previous.fontSize, lineHeight: previous.lineHeight },
        after: { fontSize: current.fontSize, lineHeight: current.lineHeight },
      });
    }
  }
  regressions.sort((a, b) => a.id.localeCompare(b.id));
  unresolved.sort((a, b) =>
    a.side === b.side ? a.id.localeCompare(b.id) : a.side === 'before' ? -1 : 1,
  );
  incompleteThemes.sort((a, b) =>
    a.side === b.side ? a.theme.localeCompare(b.theme) : a.side === 'before' ? -1 : 1,
  );
  return {
    comparatorVersion: TYPOGRAPHY_TOKEN_FIT_VERSION,
    regressions,
    unresolved,
    incompleteThemes,
  };
}
