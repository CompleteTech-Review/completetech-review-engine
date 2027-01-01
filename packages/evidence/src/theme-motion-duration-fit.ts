/** Offline evidence for newly inverted durations in explicitly paired motion themes. */
export const THEME_MOTION_DURATION_FIT_VERSION = '1.0.0';

const MAX_THEMES = 500;
const MAX_TOKENS = 20_000;
const MAX_USAGES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_CHARACTERS = 1_000_000;
const MAX_ALIAS_DEPTH = 64;
const MAX_RESOLUTION_STEPS = 1_000_000;

export interface ThemeMotionDurationToken {
  readonly key: string;
  readonly alias?: string;
  readonly value?: string;
  readonly unit?: string;
}

export interface ThemeMotionTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly ThemeMotionDurationToken[];
}

export interface ThemeMotionInventory {
  readonly themes: readonly ThemeMotionTheme[];
}

export interface ThemeMotionDurationUsage {
  readonly component: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly ordinaryTheme: string;
  readonly reducedMotionTheme: string;
}

export interface ThemeMotionDurationFitInput {
  readonly before: ThemeMotionInventory;
  readonly after: ThemeMotionInventory;
  readonly usages: readonly ThemeMotionDurationUsage[];
}

export interface ThemeMotionDurationDefinition {
  readonly theme: string;
  readonly themeFile: string;
  readonly terminalKey: string;
  readonly value: string;
  readonly unit: string;
}

export interface ThemeMotionDurationInversion {
  readonly code: 'reduced-motion-duration-longer';
  readonly component: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly ordinary: ThemeMotionDurationDefinition;
  readonly reducedMotion: ThemeMotionDurationDefinition;
}

export type ThemeMotionUnassessedCode =
  | 'unknown-theme'
  | 'incomplete-theme'
  | 'missing-reference'
  | 'unknown-reference'
  | 'alias-cycle'
  | 'missing-value'
  | 'invalid-value'
  | 'missing-unit'
  | 'unsupported-unit';

export interface ThemeMotionUnassessed {
  readonly code: ThemeMotionUnassessedCode;
  readonly side: 'before' | 'after';
  readonly theme: string;
  readonly themeFile?: string;
  readonly component: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly reference?: string;
}

export interface ThemeMotionDurationFitResult {
  readonly comparatorVersion: string;
  readonly evidenceCeiling: 'static_tool';
  readonly inversions: readonly ThemeMotionDurationInversion[];
  readonly unassessed: readonly ThemeMotionUnassessed[];
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, ThemeMotionDurationToken>;
}

type Resolution =
  | {
      readonly ok: true;
      readonly definition: ThemeMotionDurationDefinition;
      readonly amount: bigint;
      readonly scale: number;
    }
  | {
      readonly ok: false;
      readonly code: ThemeMotionUnassessedCode;
      readonly themeFile?: string;
      readonly reference?: string;
    };

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function parseAmount(value: string): { amount: bigint; scale: number } | undefined {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return undefined;
  const fraction = match[2] ?? '';
  return { amount: BigInt(`${match[1]}${fraction}`), scale: fraction.length };
}

function buildThemes(
  inventory: ThemeMotionInventory,
  label: (value: unknown) => asserts value is string,
) {
  if (
    !object(inventory) ||
    !Array.isArray(inventory.themes) ||
    inventory.themes.length > MAX_THEMES
  ) {
    throw new Error('invalid input');
  }
  const result = new Map<string, NormalizedTheme>();
  let count = 0;
  for (const theme of inventory.themes) {
    if (!object(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens))
      throw new Error('invalid theme');
    label(theme.name);
    label(theme.file);
    if (result.has(theme.name)) throw new Error('duplicate theme');
    count += theme.tokens.length;
    if (count > MAX_TOKENS) throw new Error('resource limit');
    const tokens = new Map<string, ThemeMotionDurationToken>();
    for (const token of theme.tokens) {
      if (!object(token)) throw new Error('invalid token');
      label(token.key);
      const alias = token.alias;
      const value = token.value;
      const unit = token.unit;
      if (alias !== undefined) label(alias);
      if (value !== undefined) label(value);
      if (unit !== undefined) label(unit);
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        key: token.key,
        ...(alias !== undefined ? { alias } : {}),
        ...(value !== undefined ? { value } : {}),
        ...(unit !== undefined ? { unit } : {}),
      });
    }
    result.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return result;
}

function resolve(
  themes: Map<string, NormalizedTheme>,
  name: string,
  key: string,
  budget: { steps: number },
): Resolution {
  const theme = themes.get(name);
  if (!theme) return { ok: false, code: 'unknown-theme' };
  const visited = new Set<string>();
  let current = key;
  let depth = 0;
  while (true) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    if (visited.has(current))
      return { ok: false, code: 'alias-cycle', themeFile: theme.file, reference: current };
    const token = theme.tokens.get(current);
    if (!token)
      return {
        ok: false,
        code: theme.complete ? 'missing-reference' : 'unknown-reference',
        themeFile: theme.file,
        reference: current,
      };
    visited.add(current);
    if (token.alias !== undefined) {
      if (++depth > MAX_ALIAS_DEPTH) throw new Error('resource limit');
      current = token.alias;
      continue;
    }
    if (!theme.complete)
      return { ok: false, code: 'incomplete-theme', themeFile: theme.file, reference: current };
    if (token.value === undefined)
      return { ok: false, code: 'missing-value', themeFile: theme.file, reference: current };
    const parsed = parseAmount(token.value);
    if (!parsed)
      return { ok: false, code: 'invalid-value', themeFile: theme.file, reference: current };
    if (token.unit === undefined)
      return { ok: false, code: 'missing-unit', themeFile: theme.file, reference: current };
    if (token.unit !== 'ms' && token.unit !== 's')
      return { ok: false, code: 'unsupported-unit', themeFile: theme.file, reference: current };
    return {
      ok: true,
      definition: {
        theme: name,
        themeFile: theme.file,
        terminalKey: current,
        value: token.value,
        unit: token.unit,
      },
      amount: parsed.amount * (token.unit === 's' ? 1000n : 1n),
      scale: parsed.scale,
    };
  }
}

function greater(
  left: Extract<Resolution, { ok: true }>,
  right: Extract<Resolution, { ok: true }>,
): boolean {
  const scale = Math.max(left.scale, right.scale);
  return (
    left.amount * 10n ** BigInt(scale - left.scale) >
    right.amount * 10n ** BigInt(scale - right.scale)
  );
}

export function compareThemeMotionDurationFit(
  input: ThemeMotionDurationFitInput,
): ThemeMotionDurationFitResult {
  if (
    !object(input) ||
    !object(input.before) ||
    !object(input.after) ||
    !Array.isArray(input.usages) ||
    input.usages.length > MAX_USAGES
  )
    throw new Error('invalid input');
  let characters = 0;
  function label(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH)
      throw new Error('invalid label');
    characters += value.length;
    if (characters > MAX_CHARACTERS) throw new Error('resource limit');
  }
  const beforeThemes = buildThemes(input.before, label);
  const afterThemes = buildThemes(input.after, label);
  const usages = new Map<string, ThemeMotionDurationUsage>();
  for (const usage of input.usages) {
    if (!object(usage)) throw new Error('invalid usage');
    for (const value of [
      usage.component,
      usage.file,
      usage.key,
      usage.ordinaryTheme,
      usage.reducedMotionTheme,
    ])
      label(value);
    if (typeof usage.line !== 'number' || !Number.isSafeInteger(usage.line) || usage.line < 1)
      throw new Error('invalid line');
    const coordinate = JSON.stringify([
      usage.component,
      usage.file,
      usage.line,
      usage.key,
      usage.ordinaryTheme,
      usage.reducedMotionTheme,
    ]);
    usages.set(coordinate, usage as unknown as ThemeMotionDurationUsage);
  }
  const inversions: ThemeMotionDurationInversion[] = [];
  const unassessed: ThemeMotionUnassessed[] = [];
  const budget = { steps: 0 };
  const addUnassessed = (
    side: 'before' | 'after',
    name: string,
    usage: ThemeMotionDurationUsage,
    result: Extract<Resolution, { ok: false }>,
  ) => {
    unassessed.push({
      code: result.code,
      side,
      theme: name,
      ...(result.themeFile ? { themeFile: result.themeFile } : {}),
      component: usage.component,
      file: usage.file,
      line: usage.line,
      key: usage.key,
      ...(result.reference ? { reference: result.reference } : {}),
    });
  };
  for (const [, usage] of [...usages].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  )) {
    const bOrdinary = resolve(beforeThemes, usage.ordinaryTheme, usage.key, budget);
    const bReduced = resolve(beforeThemes, usage.reducedMotionTheme, usage.key, budget);
    const aOrdinary = resolve(afterThemes, usage.ordinaryTheme, usage.key, budget);
    const aReduced = resolve(afterThemes, usage.reducedMotionTheme, usage.key, budget);
    if (!bOrdinary.ok) addUnassessed('before', usage.ordinaryTheme, usage, bOrdinary);
    if (!bReduced.ok) addUnassessed('before', usage.reducedMotionTheme, usage, bReduced);
    if (!aOrdinary.ok) addUnassessed('after', usage.ordinaryTheme, usage, aOrdinary);
    if (!aReduced.ok) addUnassessed('after', usage.reducedMotionTheme, usage, aReduced);
    if (
      bOrdinary.ok &&
      bReduced.ok &&
      aOrdinary.ok &&
      aReduced.ok &&
      !greater(bReduced, bOrdinary) &&
      greater(aReduced, aOrdinary)
    ) {
      inversions.push({
        code: 'reduced-motion-duration-longer',
        component: usage.component,
        file: usage.file,
        line: usage.line,
        key: usage.key,
        ordinary: aOrdinary.definition,
        reducedMotion: aReduced.definition,
      });
    }
  }
  return {
    comparatorVersion: THEME_MOTION_DURATION_FIT_VERSION,
    evidenceCeiling: 'static_tool',
    inversions,
    unassessed,
  };
}
