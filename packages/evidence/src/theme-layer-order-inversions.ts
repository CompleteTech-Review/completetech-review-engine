/** Offline comparison of caller-declared stacking relations across token revisions. */
export const THEME_LAYER_ORDER_VERSION = '1.0.0';
export const THEME_LAYER_ORDER_LIMITS = {
  maxThemes: 200,
  maxTokensPerTheme: 10_000,
  maxTotalTokens: 20_000,
  maxPairs: 2_000,
  maxResolutionSteps: 100_000,
  maxLabelLength: 512,
  maxTotalCharacters: 1_000_000,
  maxOutput: 2_000,
} as const;

export interface ThemeLayerLocation {
  readonly file: string;
  readonly line: number;
}
export interface ThemeLayerToken {
  readonly key: string;
  readonly value?: number;
  readonly alias?: string;
  readonly location: ThemeLayerLocation;
}
export interface ThemeLayerTheme {
  readonly name: string;
  readonly complete: boolean;
  readonly tokens: readonly ThemeLayerToken[];
}
export interface ThemeLayerPair {
  readonly context: string;
  readonly above: string;
  readonly below: string;
  readonly location: ThemeLayerLocation;
}
export interface ThemeLayerRevision {
  readonly themes: readonly ThemeLayerTheme[];
  readonly pairs: readonly ThemeLayerPair[];
}
export interface ThemeLayerOrderInput {
  readonly before: ThemeLayerRevision;
  readonly after: ThemeLayerRevision;
}
export interface ThemeLayerSnapshot {
  readonly above: {
    readonly key: string;
    readonly terminalKey: string;
    readonly value: number;
    readonly location: ThemeLayerLocation;
  };
  readonly below: {
    readonly key: string;
    readonly terminalKey: string;
    readonly value: number;
    readonly location: ThemeLayerLocation;
  };
}
export interface ThemeLayerInversion {
  readonly code: 'theme-layer-order-inversion';
  readonly kind: 'equal' | 'reversed';
  readonly theme: string;
  readonly context: string;
  readonly aboveKey: string;
  readonly belowKey: string;
  readonly declarationLocation: {
    readonly before: ThemeLayerLocation;
    readonly after: ThemeLayerLocation;
  };
  readonly before: ThemeLayerSnapshot;
  readonly after: ThemeLayerSnapshot;
}
export interface ThemeLayerUnassessed {
  readonly code: 'incomplete-theme' | 'changed-pair' | 'unresolved-token';
  readonly theme?: string;
  readonly context: string;
  readonly aboveKey: string;
  readonly belowKey: string;
  readonly side?: 'before' | 'after' | 'both';
  readonly reference?: string;
}
export interface ThemeLayerOrderResult {
  readonly comparatorVersion: string;
  readonly inversions: readonly ThemeLayerInversion[];
  readonly unassessed: readonly ThemeLayerUnassessed[];
  readonly truncated: boolean;
}

type TokenMap = Map<string, ThemeLayerToken>;
type Resolved = { terminalKey: string; value: number; location: ThemeLayerLocation };
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const loc = (x: ThemeLayerLocation) => ({ file: x.file, line: x.line });
const pairId = (p: ThemeLayerPair) => JSON.stringify([p.context, p.above, p.below]);

export function compareThemeLayerOrder(input: ThemeLayerOrderInput): ThemeLayerOrderResult {
  if (!input || !input.before || !input.after) throw new Error('invalid input');
  let chars = 0;
  let steps = 0;
  function label(x: unknown): asserts x is string {
    if (typeof x !== 'string' || !x.trim() || x.length > THEME_LAYER_ORDER_LIMITS.maxLabelLength)
      throw new Error('invalid label');
    chars += x.length;
    if (chars > THEME_LAYER_ORDER_LIMITS.maxTotalCharacters) throw new Error('resource limit');
  }
  const location = (x: ThemeLayerLocation): ThemeLayerLocation => {
    if (!x || typeof x !== 'object') throw new Error('invalid location');
    label(x.file);
    if (!Number.isSafeInteger(x.line) || x.line < 1) throw new Error('invalid line');
    return loc(x);
  };
  const build = (rev: ThemeLayerRevision) => {
    if (
      !Array.isArray(rev.themes) ||
      !Array.isArray(rev.pairs) ||
      rev.themes.length > THEME_LAYER_ORDER_LIMITS.maxThemes ||
      rev.pairs.length > THEME_LAYER_ORDER_LIMITS.maxPairs
    )
      throw new Error('resource limit');
    const themes = new Map<string, { complete: boolean; tokens: TokenMap }>();
    let total = 0;
    for (const t of rev.themes) {
      label(t.name);
      if (
        themes.has(t.name) ||
        typeof t.complete !== 'boolean' ||
        !Array.isArray(t.tokens) ||
        t.tokens.length > THEME_LAYER_ORDER_LIMITS.maxTokensPerTheme
      )
        throw new Error('invalid theme');
      total += t.tokens.length;
      if (total > THEME_LAYER_ORDER_LIMITS.maxTotalTokens) throw new Error('resource limit');
      const tokens: TokenMap = new Map();
      for (const token of t.tokens) {
        label(token.key);
        if (tokens.has(token.key)) throw new Error('duplicate token');
        if (token.alias !== undefined) label(token.alias);
        tokens.set(token.key, { ...token, location: location(token.location) });
      }
      themes.set(t.name, { complete: t.complete, tokens });
    }
    const pairs = new Map<string, ThemeLayerPair>();
    for (const p of rev.pairs) {
      label(p.context);
      label(p.above);
      label(p.below);
      if (p.above === p.below) throw new Error('invalid pair');
      const id = pairId(p);
      if (pairs.has(id)) throw new Error('duplicate pair');
      pairs.set(id, { ...p, location: location(p.location) });
    }
    return { themes, pairs };
  };
  const before = build(input.before);
  const after = build(input.after);
  const inversions: ThemeLayerInversion[] = [];
  const unassessed: ThemeLayerUnassessed[] = [];
  const pairIds = [...new Set([...before.pairs.keys(), ...after.pairs.keys()])].sort();
  const themeNames = [...new Set([...before.themes.keys(), ...after.themes.keys()])].sort();
  const resolve = (tokens: TokenMap, key: string): Resolved | undefined => {
    const seen = new Set<string>();
    let at = key;
    while (++steps <= THEME_LAYER_ORDER_LIMITS.maxResolutionSteps) {
      if (seen.has(at)) return undefined;
      seen.add(at);
      const t = tokens.get(at);
      if (!t) return undefined;
      if (t.alias !== undefined) {
        at = t.alias;
        continue;
      }
      if (t.value === undefined || !Number.isSafeInteger(t.value)) return undefined;
      return { terminalKey: at, value: t.value, location: loc(t.location) };
    }
    throw new Error('resource limit');
  };
  for (const id of pairIds) {
    const bp = before.pairs.get(id);
    const ap = after.pairs.get(id);
    const p = bp ?? ap!;
    if (!bp || !ap) {
      unassessed.push({
        code: 'changed-pair',
        context: p.context,
        aboveKey: p.above,
        belowKey: p.below,
        side: bp ? 'after' : 'before',
      });
      continue;
    }
    for (const theme of themeNames) {
      const bt = before.themes.get(theme);
      const at = after.themes.get(theme);
      if (!bt || !at || !bt.complete || !at.complete) {
        unassessed.push({
          code: 'incomplete-theme',
          theme,
          context: p.context,
          aboveKey: p.above,
          belowKey: p.below,
          side:
            (!bt || !bt.complete) && (!at || !at.complete)
              ? 'both'
              : !bt || !bt.complete
                ? 'before'
                : 'after',
        });
        continue;
      }
      const ba = resolve(bt.tokens, p.above);
      const bb = resolve(bt.tokens, p.below);
      const aa = resolve(at.tokens, p.above);
      const ab = resolve(at.tokens, p.below);
      if (!ba || !bb || !aa || !ab) {
        unassessed.push({
          code: 'unresolved-token',
          theme,
          context: p.context,
          aboveKey: p.above,
          belowKey: p.below,
          side: !ba || !bb ? (!aa || !ab ? 'both' : 'before') : 'after',
          reference: !ba ? p.above : !bb ? p.below : !aa ? p.above : p.below,
        });
        continue;
      }
      if (!(ba.value > bb.value) || aa.value > ab.value) continue;
      inversions.push({
        code: 'theme-layer-order-inversion',
        kind: aa.value === ab.value ? 'equal' : 'reversed',
        theme,
        context: p.context,
        aboveKey: p.above,
        belowKey: p.below,
        declarationLocation: { before: loc(bp.location), after: loc(ap.location) },
        before: { above: { key: p.above, ...ba }, below: { key: p.below, ...bb } },
        after: { above: { key: p.above, ...aa }, below: { key: p.below, ...ab } },
      });
    }
  }
  inversions.sort(
    (a, b) =>
      cmp(a.theme, b.theme) ||
      cmp(a.context, b.context) ||
      cmp(a.aboveKey, b.aboveKey) ||
      cmp(a.belowKey, b.belowKey),
  );
  unassessed.sort(
    (a, b) =>
      cmp(a.theme ?? '', b.theme ?? '') ||
      cmp(a.context, b.context) ||
      cmp(a.aboveKey, b.aboveKey) ||
      cmp(a.belowKey, b.belowKey) ||
      cmp(a.code, b.code),
  );
  const truncated = inversions.length + unassessed.length > THEME_LAYER_ORDER_LIMITS.maxOutput;
  return {
    comparatorVersion: THEME_LAYER_ORDER_VERSION,
    inversions: inversions.slice(0, THEME_LAYER_ORDER_LIMITS.maxOutput),
    unassessed: unassessed.slice(
      0,
      Math.max(0, THEME_LAYER_ORDER_LIMITS.maxOutput - inversions.length),
    ),
    truncated,
  };
}
