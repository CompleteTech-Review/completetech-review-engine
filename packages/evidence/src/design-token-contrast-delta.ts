/** Offline comparison of explicitly paired design token contrast across theme snapshots. */
export const DESIGN_TOKEN_CONTRAST_DELTA_VERSION = '1.0.0';

const MAX_THEMES = 500;
const MAX_TOKENS = 20_000;
const MAX_USAGES = 5_000;
const MAX_LABEL = 1_024;
const MAX_STEPS = 1_000_000;

export interface DesignTokenContrastColor {
  /** Caller-resolved sRGB channels, each in the inclusive range 0..1. */
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** Omitted means opaque. Values below 1 are not composited by this check. */
  readonly a?: number;
}
export interface DesignTokenContrastToken {
  readonly key: string;
  readonly alias?: string;
  readonly color?: DesignTokenContrastColor;
  readonly gradient?: boolean;
}
export interface DesignTokenContrastTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenContrastToken[];
}
export interface DesignTokenContrastInventory {
  readonly themes: readonly DesignTokenContrastTheme[];
}
export interface DesignTokenContrastUsage {
  readonly theme: string;
  readonly afterTheme?: string;
  readonly file: string;
  readonly line: number;
  readonly foregroundKey: string;
  readonly backgroundKey: string;
  readonly minimumRatio: number;
}
export interface DesignTokenContrastDeltaInput {
  readonly before: DesignTokenContrastInventory;
  readonly after: DesignTokenContrastInventory;
  readonly usages: readonly DesignTokenContrastUsage[];
}
export interface DesignTokenContrastSource {
  readonly theme: string;
  readonly themeFile: string;
  readonly terminalKey: string;
  readonly color: DesignTokenContrastColor;
}
export interface DesignTokenContrastRegression {
  readonly code: 'contrast-regressed';
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly foregroundKey: string;
  readonly backgroundKey: string;
  readonly minimumRatio: number;
  readonly beforeRatio: number;
  readonly afterRatio: number;
  readonly before: {
    readonly foreground: DesignTokenContrastSource;
    readonly background: DesignTokenContrastSource;
  };
  readonly after: {
    readonly foreground: DesignTokenContrastSource;
    readonly background: DesignTokenContrastSource;
  };
}
export type DesignTokenContrastUnresolvedCode =
  | 'unknown-theme'
  | 'incomplete-theme'
  | 'missing-reference'
  | 'alias-cycle'
  | 'missing-color'
  | 'gradient'
  | 'alpha';
export interface DesignTokenContrastUnresolved {
  readonly code: DesignTokenContrastUnresolvedCode;
  readonly side: 'before' | 'after';
  readonly role: 'foreground' | 'background';
  readonly theme: string;
  readonly themeFile?: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly reference?: string;
}
export interface DesignTokenContrastDeltaResult {
  readonly comparatorVersion: string;
  readonly regressions: readonly DesignTokenContrastRegression[];
  readonly unresolved: readonly DesignTokenContrastUnresolved[];
}

interface Theme {
  file: string;
  complete: boolean;
  tokens: Map<string, DesignTokenContrastToken>;
}
type Resolved =
  | { source: DesignTokenContrastSource }
  | { code: DesignTokenContrastUnresolvedCode; themeFile?: string; reference?: string };
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function luminance(color: DesignTokenContrastColor): number {
  const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}
function ratio(a: DesignTokenContrastColor, b: DesignTokenContrastColor): number {
  const l1 = luminance(a),
    l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function compareDesignTokenContrastDelta(
  input: DesignTokenContrastDeltaInput,
): DesignTokenContrastDeltaResult {
  if (
    !object(input) ||
    !object(input.before) ||
    !object(input.after) ||
    !Array.isArray(input.usages) ||
    input.usages.length > MAX_USAGES
  )
    throw new Error('invalid input');
  function label(v: unknown): asserts v is string {
    if (typeof v !== 'string' || !v.trim() || v.length > MAX_LABEL)
      throw new Error('invalid label');
  }
  const inventory = (value: DesignTokenContrastInventory): Map<string, Theme> => {
    if (!object(value) || !Array.isArray(value.themes) || value.themes.length > MAX_THEMES)
      throw new Error('invalid inventory');
    const result = new Map<string, Theme>();
    let count = 0;
    for (const t of value.themes) {
      if (!object(t) || typeof t.complete !== 'boolean' || !Array.isArray(t.tokens))
        throw new Error('invalid theme');
      label(t.name);
      label(t.file);
      if (result.has(t.name)) throw new Error('duplicate theme');
      count += t.tokens.length;
      if (count > MAX_TOKENS) throw new Error('resource limit');
      const tokens = new Map<string, DesignTokenContrastToken>();
      for (const token of t.tokens) {
        if (!object(token)) throw new Error('invalid token');
        label(token.key);
        if (token.alias !== undefined) label(token.alias);
        if (token.gradient !== undefined && typeof token.gradient !== 'boolean')
          throw new Error('invalid gradient');
        if (token.color !== undefined) {
          const c = token.color;
          if (
            !object(c) ||
            ![c.r, c.g, c.b].every(
              (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1,
            ) ||
            (c.a !== undefined &&
              (typeof c.a !== 'number' || !Number.isFinite(c.a) || c.a < 0 || c.a > 1))
          )
            throw new Error('invalid color');
        }
        if (tokens.has(token.key)) throw new Error('duplicate token');
        tokens.set(token.key, token as unknown as DesignTokenContrastToken);
      }
      result.set(t.name, { file: t.file, complete: t.complete, tokens });
    }
    return result;
  };
  const beforeThemes = inventory(input.before),
    afterThemes = inventory(input.after);
  function resolve(
    themes: Map<string, Theme>,
    themeName: string,
    key: string,
    budget: { n: number },
  ): Resolved {
    const theme = themes.get(themeName);
    if (!theme) return { code: 'unknown-theme' };
    if (!theme.complete) return { code: 'incomplete-theme', themeFile: theme.file };
    const seen = new Set<string>();
    let ref = key;
    while (true) {
      if (++budget.n > MAX_STEPS) throw new Error('resource limit');
      if (seen.has(ref)) return { code: 'alias-cycle', themeFile: theme.file, reference: ref };
      const token = theme.tokens.get(ref);
      if (!token) return { code: 'missing-reference', themeFile: theme.file, reference: ref };
      seen.add(ref);
      if (token.alias !== undefined) {
        ref = token.alias;
        continue;
      }
      if (token.gradient) return { code: 'gradient', themeFile: theme.file, reference: ref };
      if (!token.color) return { code: 'missing-color', themeFile: theme.file, reference: ref };
      if (token.color.a !== undefined && token.color.a !== 1)
        return { code: 'alpha', themeFile: theme.file, reference: ref };
      return {
        source: {
          theme: themeName,
          themeFile: theme.file,
          terminalKey: ref,
          color: { r: token.color.r, g: token.color.g, b: token.color.b },
        },
      };
    }
  }
  const usages = new Map<string, DesignTokenContrastUsage>();
  for (const u of input.usages) {
    if (!object(u)) throw new Error('invalid usage');
    label(u.theme);
    if (u.afterTheme !== undefined) label(u.afterTheme);
    label(u.file);
    label(u.foregroundKey);
    label(u.backgroundKey);
    if (
      typeof u.line !== 'number' ||
      !Number.isSafeInteger(u.line) ||
      u.line < 1 ||
      typeof u.minimumRatio !== 'number' ||
      !Number.isFinite(u.minimumRatio) ||
      u.minimumRatio < 1 ||
      u.minimumRatio > 21
    )
      throw new Error('invalid usage');
    const entry: DesignTokenContrastUsage = {
      theme: u.theme,
      afterTheme: u.afterTheme ?? u.theme,
      file: u.file,
      line: u.line,
      foregroundKey: u.foregroundKey,
      backgroundKey: u.backgroundKey,
      minimumRatio: u.minimumRatio,
    };
    usages.set(
      JSON.stringify([
        entry.theme,
        entry.afterTheme,
        entry.file,
        entry.line,
        entry.foregroundKey,
        entry.backgroundKey,
      ]),
      entry,
    );
  }
  const regressions: DesignTokenContrastRegression[] = [],
    unresolved: DesignTokenContrastUnresolved[] = [],
    budget = { n: 0 };
  for (const [, u] of [...usages].sort(([a], [b]) => cmp(a, b))) {
    const sides = [
      { side: 'before' as const, theme: u.theme, themes: beforeThemes },
      { side: 'after' as const, theme: u.afterTheme!, themes: afterThemes },
    ];
    const resolved = sides.map((s) =>
      (['foreground', 'background'] as const).map((role) => {
        const key = role === 'foreground' ? u.foregroundKey : u.backgroundKey;
        const r = resolve(s.themes, s.theme, key, budget);
        if ('code' in r)
          unresolved.push({
            code: r.code,
            side: s.side,
            role,
            theme: s.theme,
            ...(r.themeFile ? { themeFile: r.themeFile } : {}),
            file: u.file,
            line: u.line,
            key,
            ...(r.reference ? { reference: r.reference } : {}),
          });
        return r;
      }),
    );
    if (resolved.some((pair) => pair.some((r) => 'code' in r))) continue;
    const [bf, bb] = resolved[0] as [
      { source: DesignTokenContrastSource },
      { source: DesignTokenContrastSource },
    ];
    const [af, ab] = resolved[1] as [
      { source: DesignTokenContrastSource },
      { source: DesignTokenContrastSource },
    ];
    const beforeRatio = ratio(bf.source.color, bb.source.color),
      afterRatio = ratio(af.source.color, ab.source.color);
    if (beforeRatio >= u.minimumRatio && afterRatio < u.minimumRatio)
      regressions.push({
        code: 'contrast-regressed',
        theme: u.theme,
        file: u.file,
        line: u.line,
        foregroundKey: u.foregroundKey,
        backgroundKey: u.backgroundKey,
        minimumRatio: u.minimumRatio,
        beforeRatio,
        afterRatio,
        before: { foreground: bf.source, background: bb.source },
        after: { foreground: af.source, background: ab.source },
      });
  }
  return { comparatorVersion: DESIGN_TOKEN_CONTRAST_DELTA_VERSION, regressions, unresolved };
}
