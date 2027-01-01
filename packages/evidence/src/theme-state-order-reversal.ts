import type {
  DesignTokenStateInventory,
  DesignTokenStateUsage,
} from './design-token-state-distinction.js';

/** Offline comparison of relative luminance ordering reversals for explicit component state pairs. */
export const THEME_STATE_ORDER_REVERSAL_VERSION = '1.0.0';

const MAX_THEMES = 500;
const MAX_TOKENS = 20_000;
const MAX_PAIRS = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;

export type ThemeStateOrderExpectation = 'first-lighter' | 'first-darker';

export interface ThemeStateOrderPair {
  readonly component: string;
  readonly first: DesignTokenStateUsage;
  readonly second: DesignTokenStateUsage;
  readonly expectedOrder: ThemeStateOrderExpectation;
}

export interface ThemeStateOrderReversalInput {
  readonly before: DesignTokenStateInventory;
  readonly after: DesignTokenStateInventory;
  readonly pairs: readonly ThemeStateOrderPair[];
}

export type ThemeStateOrderInconclusiveReason =
  'incomplete-theme' | 'unresolved-token' | 'alias-cycle' | 'unsupported-color' | 'equal-luminance';

export interface ThemeStateOrderReversalDiagnostic {
  readonly code: 'state-luminance-order-reversed';
  readonly theme: string;
  readonly themeFile: string;
  readonly component: string;
  readonly first: DesignTokenStateUsage;
  readonly second: DesignTokenStateUsage;
  readonly expectedOrder: ThemeStateOrderExpectation;
  readonly beforeColors: readonly [string, string];
  readonly afterColors: readonly [string, string];
  readonly beforeLuminance: readonly [number, number];
  readonly afterLuminance: readonly [number, number];
  readonly evidenceCeiling: 'static_tool';
}

export interface ThemeStateOrderInconclusive {
  readonly theme: string;
  readonly themeFile: string;
  readonly component: string;
  readonly first: DesignTokenStateUsage;
  readonly second: DesignTokenStateUsage;
  readonly expectedOrder: ThemeStateOrderExpectation;
  readonly reason: ThemeStateOrderInconclusiveReason;
}

interface Theme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, { alias?: string; color?: string }>;
}

type ResolveResult =
  | { readonly ok: true; readonly color: string }
  | {
      readonly ok: false;
      readonly reason: 'unresolved-token' | 'alias-cycle' | 'unsupported-color';
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeColor(value: string): string | undefined {
  if (/^#[\da-fA-F]{6}$/.test(value)) return value.toUpperCase();
  if (/^#[\da-fA-F]{8}$/.test(value) && value.slice(7).toUpperCase() === 'FF') {
    return value.slice(0, 7).toUpperCase();
  }
  return undefined;
}

function linearizeChannel(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(normalizedHex: string): number {
  const r = Number.parseInt(normalizedHex.slice(1, 3), 16) / 255;
  const g = Number.parseInt(normalizedHex.slice(3, 5), 16) / 255;
  const b = Number.parseInt(normalizedHex.slice(5, 7), 16) / 255;
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function flipExpectation(expectation: ThemeStateOrderExpectation): ThemeStateOrderExpectation {
  return expectation === 'first-lighter' ? 'first-darker' : 'first-lighter';
}

function buildInventory(
  inventory: DesignTokenStateInventory,
  label: (value: unknown) => asserts value is string,
): Map<string, Theme> {
  if (
    !isObject(inventory) ||
    !Array.isArray(inventory.themes) ||
    inventory.themes.length > MAX_THEMES
  )
    throw new Error('invalid input');
  const themes = new Map<string, Theme>();
  let count = 0;
  for (const theme of inventory.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens))
      throw new Error('invalid theme');
    label(theme.name);
    label(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    count += theme.tokens.length;
    if (count > MAX_TOKENS) throw new Error('resource limit');
    const tokens = new Map<string, { alias?: string; color?: string }>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      label(token.key);
      if (token.alias !== undefined) label(token.alias);
      if (token.color !== undefined) {
        if (typeof token.color !== 'string') throw new Error('invalid color');
        label(token.color);
      }
      if (token.alias !== undefined && token.color !== undefined)
        throw new Error('ambiguous token');
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        ...(token.color !== undefined ? { color: token.color } : {}),
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return themes;
}

function resolve(
  themes: Map<string, Theme>,
  themeName: string,
  key: string,
  budget: { steps: number },
): ResolveResult {
  const theme = themes.get(themeName);
  if (!theme?.complete) return { ok: false, reason: 'unresolved-token' };
  const visited = new Set<string>();
  let reference = key;
  while (true) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    if (visited.has(reference)) return { ok: false, reason: 'alias-cycle' };
    const token = theme.tokens.get(reference);
    if (!token) return { ok: false, reason: 'unresolved-token' };
    visited.add(reference);
    if (token.alias === undefined) {
      if (token.color === undefined) return { ok: false, reason: 'unresolved-token' };
      const normalized = normalizeColor(token.color);
      return normalized === undefined
        ? { ok: false, reason: 'unsupported-color' }
        : { ok: true, color: normalized };
    }
    reference = token.alias;
  }
}

export function compareThemeStateOrderReversal(input: ThemeStateOrderReversalInput): {
  readonly comparatorVersion: string;
  readonly diagnostics: readonly ThemeStateOrderReversalDiagnostic[];
  readonly inconclusive: readonly ThemeStateOrderInconclusive[];
} {
  if (
    !isObject(input) ||
    !isObject(input.before) ||
    !isObject(input.after) ||
    !Array.isArray(input.pairs) ||
    input.pairs.length > MAX_PAIRS
  )
    throw new Error('invalid input');
  let characters = 0;
  function label(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH)
      throw new Error('invalid label');
    characters += value.length;
    if (characters > MAX_CHARACTERS) throw new Error('resource limit');
  }
  const before = buildInventory(input.before, label);
  const after = buildInventory(input.after, label);
  const pairs = new Map<string, ThemeStateOrderPair>();
  function normalizeUsage(value: unknown): DesignTokenStateUsage {
    if (!isObject(value)) throw new Error('invalid usage');
    const state = value.state;
    const file = value.file;
    const key = value.key;
    const line = value.line;
    label(state);
    label(file);
    label(key);
    if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1)
      throw new Error('invalid line');
    return { state, file, line, key };
  }
  for (const pair of input.pairs) {
    if (!isObject(pair)) throw new Error('invalid pair');
    const component = pair.component;
    label(component);
    if (pair.expectedOrder !== 'first-lighter' && pair.expectedOrder !== 'first-darker')
      throw new Error('invalid expectation');
    const normalizedFirst = normalizeUsage(pair.first);
    const normalizedSecond = normalizeUsage(pair.second);
    if (normalizedFirst.state === normalizedSecond.state) throw new Error('duplicate state');
    const swap = normalizedFirst.state > normalizedSecond.state;
    const first = swap ? normalizedSecond : normalizedFirst;
    const second = swap ? normalizedFirst : normalizedSecond;
    const expectedOrder = swap ? flipExpectation(pair.expectedOrder) : pair.expectedOrder;
    const id = JSON.stringify([component, first, second]);
    const existing = pairs.get(id);
    if (existing) {
      if (existing.expectedOrder !== expectedOrder) throw new Error('conflicting expectation');
      continue;
    }
    pairs.set(id, { component, first, second, expectedOrder });
  }
  const diagnostics: ThemeStateOrderReversalDiagnostic[] = [];
  const inconclusive: ThemeStateOrderInconclusive[] = [];
  const budget = { steps: 0 };
  const orderedPairs = [...pairs.values()].sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b), 'en'),
  );
  for (const [themeName, beforeTheme] of [...before].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const afterTheme = after.get(themeName);
    if (!beforeTheme.complete || !afterTheme?.complete) {
      const themeFile = afterTheme?.file ?? beforeTheme.file;
      for (const pair of orderedPairs) {
        inconclusive.push({
          theme: themeName,
          themeFile,
          component: pair.component,
          first: pair.first,
          second: pair.second,
          expectedOrder: pair.expectedOrder,
          reason: 'incomplete-theme',
        });
      }
      continue;
    }
    for (const pair of orderedPairs) {
      const base = {
        theme: themeName,
        themeFile: afterTheme.file,
        component: pair.component,
        first: pair.first,
        second: pair.second,
        expectedOrder: pair.expectedOrder,
      };
      const beforeFirst = resolve(before, themeName, pair.first.key, budget);
      const beforeSecond = resolve(before, themeName, pair.second.key, budget);
      const afterFirst = resolve(after, themeName, pair.first.key, budget);
      const afterSecond = resolve(after, themeName, pair.second.key, budget);
      const firstFailure = [beforeFirst, beforeSecond, afterFirst, afterSecond].find(
        (result) => !result.ok,
      );
      if (firstFailure && !firstFailure.ok) {
        inconclusive.push({ ...base, reason: firstFailure.reason });
        continue;
      }
      if (!beforeFirst.ok || !beforeSecond.ok || !afterFirst.ok || !afterSecond.ok) continue;
      const beforeLumFirst = relativeLuminance(beforeFirst.color);
      const beforeLumSecond = relativeLuminance(beforeSecond.color);
      const afterLumFirst = relativeLuminance(afterFirst.color);
      const afterLumSecond = relativeLuminance(afterSecond.color);
      if (beforeLumFirst === beforeLumSecond) {
        inconclusive.push({ ...base, reason: 'equal-luminance' });
        continue;
      }
      const beforeSatisfied =
        pair.expectedOrder === 'first-lighter'
          ? beforeLumFirst > beforeLumSecond
          : beforeLumFirst < beforeLumSecond;
      if (!beforeSatisfied) continue;
      if (afterFirst.color === afterSecond.color || afterLumFirst === afterLumSecond) {
        inconclusive.push({ ...base, reason: 'equal-luminance' });
        continue;
      }
      const afterReversed =
        pair.expectedOrder === 'first-lighter'
          ? afterLumFirst < afterLumSecond
          : afterLumFirst > afterLumSecond;
      if (!afterReversed) continue;
      diagnostics.push({
        code: 'state-luminance-order-reversed',
        ...base,
        beforeColors: [beforeFirst.color, beforeSecond.color],
        afterColors: [afterFirst.color, afterSecond.color],
        beforeLuminance: [beforeLumFirst, beforeLumSecond],
        afterLuminance: [afterLumFirst, afterLumSecond],
        evidenceCeiling: 'static_tool',
      });
    }
  }
  return {
    comparatorVersion: THEME_STATE_ORDER_REVERSAL_VERSION,
    diagnostics,
    inconclusive,
  };
}
