/** Offline detection of responsive breakpoint thresholds collapsed by theme changes. */
export const THEME_BREAKPOINT_COLLISIONS_VERSION = '1.0.0';

export interface BreakpointLocation {
  readonly file: string;
  readonly line: number;
}
export interface BreakpointToken {
  readonly key: string;
  readonly value?: number;
  readonly unit?: string;
  readonly alias?: string;
  readonly location: BreakpointLocation;
}
export interface ResponsiveRangeUse {
  readonly from: string;
  readonly to: string;
  readonly component: string;
  readonly location: BreakpointLocation;
}
export interface BreakpointTheme {
  readonly name: string;
  readonly complete: boolean;
  readonly tokens: readonly BreakpointToken[];
  readonly ranges: readonly ResponsiveRangeUse[];
}
export interface ThemeBreakpointCollisionInput {
  readonly before: readonly BreakpointTheme[];
  readonly after: readonly BreakpointTheme[];
  /** Optional caller-resolved comparable lengths for otherwise mixed units. */
  readonly comparableLengths?: Readonly<Record<string, number>>;
}
export interface ThemeBreakpointCollision {
  readonly theme: string;
  readonly lowerKey: string;
  readonly upperKey: string;
  readonly before: { readonly lower: number; readonly upper: number; readonly unit: string };
  readonly after: { readonly value: number; readonly unit: string };
  readonly aliasPaths: { readonly lower: readonly string[]; readonly upper: readonly string[] };
  readonly zeroWidthRanges: readonly {
    readonly from: string;
    readonly to: string;
    readonly components: readonly string[];
    readonly locations: readonly BreakpointLocation[];
  }[];
}
export interface ThemeBreakpointUnassessed {
  readonly theme: string;
  readonly code: 'incomplete-inventory' | 'unresolved-alias' | 'incompatible-units';
  readonly key?: string;
  readonly reference?: string;
}
export interface ThemeBreakpointCollisionResult {
  readonly version: string;
  readonly evidence: 'static_tool';
  readonly collisions: readonly ThemeBreakpointCollision[];
  readonly unassessed: readonly ThemeBreakpointUnassessed[];
}

type ThemeMap = Map<string, BreakpointTheme>;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function themes(input: readonly BreakpointTheme[]): ThemeMap {
  if (!Array.isArray(input) || input.length > 200) throw new Error('invalid theme inventory');
  const result: ThemeMap = new Map();
  for (const theme of input) {
    if (
      !theme ||
      typeof theme.name !== 'string' ||
      !theme.name.trim() ||
      typeof theme.complete !== 'boolean' ||
      !Array.isArray(theme.tokens) ||
      !Array.isArray(theme.ranges)
    )
      throw new Error('invalid theme');
    if (result.has(theme.name)) throw new Error('duplicate theme');
    if (theme.tokens.length > 10000 || theme.ranges.length > 20000)
      throw new Error('resource limit');
    const keys = new Set<string>();
    for (const token of theme.tokens) {
      if (!token || typeof token.key !== 'string' || !token.key.trim() || keys.has(token.key))
        throw new Error('invalid or duplicate token');
      keys.add(token.key);
      if (
        token.value !== undefined &&
        (typeof token.value !== 'number' || !Number.isFinite(token.value))
      )
        throw new Error('invalid value');
      if (token.alias !== undefined && (typeof token.alias !== 'string' || !token.alias.trim()))
        throw new Error('invalid alias');
      if (token.unit !== undefined && (typeof token.unit !== 'string' || !token.unit.trim()))
        throw new Error('invalid unit');
      if (
        !token.location ||
        typeof token.location.file !== 'string' ||
        !Number.isSafeInteger(token.location.line) ||
        token.location.line < 1
      )
        throw new Error('invalid location');
    }
    for (const range of theme.ranges) {
      if (
        !range ||
        typeof range.from !== 'string' ||
        !range.from.trim() ||
        typeof range.to !== 'string' ||
        !range.to.trim() ||
        typeof range.component !== 'string' ||
        !range.component.trim() ||
        !range.location ||
        typeof range.location.file !== 'string' ||
        !Number.isSafeInteger(range.location.line) ||
        range.location.line < 1
      )
        throw new Error('invalid range');
    }
    result.set(theme.name, theme);
  }
  return result;
}
function resolve(
  theme: BreakpointTheme,
  key: string,
): { value: number; unit: string; path: string[] } | undefined {
  const map = new Map(theme.tokens.map((t) => [t.key, t]));
  const path: string[] = [];
  const seen = new Set<string>();
  let current = key;
  while (!seen.has(current)) {
    seen.add(current);
    path.push(current);
    const token = map.get(current);
    if (!token) return undefined;
    if (token.alias !== undefined) {
      current = token.alias;
      continue;
    }
    if (token.value === undefined || token.unit === undefined) return undefined;
    return { value: token.value, unit: token.unit, path };
  }
  return undefined;
}
function comparable(
  r: { value: number; unit: string },
  table: Readonly<Record<string, number>> | undefined,
  requireResolved = false,
): number | undefined {
  const resolved = table?.[`${r.value}${r.unit}`];
  return resolved !== undefined ? resolved : requireResolved ? undefined : r.value;
}

export function detectThemeBreakpointCollisions(
  input: ThemeBreakpointCollisionInput,
): ThemeBreakpointCollisionResult {
  if (!input || !Array.isArray(input.before) || !Array.isArray(input.after))
    throw new Error('invalid input');
  const before = themes(input.before);
  const after = themes(input.after);
  const collisions: ThemeBreakpointCollision[] = [];
  const unassessed: ThemeBreakpointUnassessed[] = [];
  for (const name of [...new Set([...before.keys(), ...after.keys()])].sort(cmp)) {
    const b = before.get(name),
      a = after.get(name);
    if (!b?.complete || !a?.complete) {
      unassessed.push({ theme: name, code: 'incomplete-inventory' });
      continue;
    }
    const afterKeys = new Set(a.tokens.map((t) => t.key));
    const afterRanges = a.ranges;
    for (let i = 0; i < b.tokens.length; i++)
      for (let j = i + 1; j < b.tokens.length; j++) {
        const lowerKey = b.tokens[i]!.key,
          upperKey = b.tokens[j]!.key;
        if (!afterKeys.has(lowerKey) || !afterKeys.has(upperKey)) continue;
        const bl = resolve(b, lowerKey),
          bu = resolve(b, upperKey),
          al = resolve(a, lowerKey),
          au = resolve(a, upperKey);
        if (!bl || !bu || !al || !au) {
          unassessed.push({
            theme: name,
            code: 'unresolved-alias',
            key: !bl ? lowerKey : !bu ? upperKey : !al ? lowerKey : upperKey,
          });
          continue;
        }
        if (bl.unit !== bu.unit || al.unit !== au.unit || bl.unit !== al.unit) {
          const resolved = [bl, bu, al, au].map((r) =>
            comparable(r, input.comparableLengths, true),
          );
          if (resolved.some((v) => v === undefined)) {
            unassessed.push({ theme: name, code: 'incompatible-units', key: lowerKey });
            continue;
          }
        }
        const mixed = new Set([bl.unit, bu.unit, al.unit, au.unit]).size > 1;
        const bv1 = comparable(bl, input.comparableLengths, mixed)!,
          bv2 = comparable(bu, input.comparableLengths, mixed)!;
        const av1 = comparable(al, input.comparableLengths, mixed)!,
          av2 = comparable(au, input.comparableLengths, mixed)!;
        if (bv1 === bv2 || av1 !== av2) continue;
        const rangeMap = new Map<
          string,
          { components: Set<string>; locations: BreakpointLocation[] }
        >();
        for (const range of afterRanges)
          if (
            comparable(
              resolve(a, range.from) ?? { value: NaN, unit: '' },
              input.comparableLengths,
              mixed,
            ) === av1 &&
            comparable(
              resolve(a, range.to) ?? { value: NaN, unit: '' },
              input.comparableLengths,
              mixed,
            ) === av2
          ) {
            const id = `${range.from}\0${range.to}`;
            const entry = rangeMap.get(id) ?? { components: new Set<string>(), locations: [] };
            entry.components.add(range.component);
            entry.locations.push(range.location);
            rangeMap.set(id, entry);
          }
        collisions.push({
          theme: name,
          lowerKey,
          upperKey,
          before: { lower: bl.value, upper: bu.value, unit: bl.unit },
          after: { value: av1, unit: al.unit },
          aliasPaths: { lower: al.path, upper: au.path },
          zeroWidthRanges: [...rangeMap]
            .sort(([x], [y]) => cmp(x, y))
            .map(([id, v]) => ({
              from: id.split('\0')[0]!,
              to: id.split('\0')[1]!,
              components: [...v.components].sort(cmp),
              locations: v.locations.sort((x, y) => cmp(x.file, y.file) || x.line - y.line),
            })),
        });
      }
  }
  collisions.sort(
    (x, y) => cmp(x.theme, y.theme) || cmp(x.lowerKey, y.lowerKey) || cmp(x.upperKey, y.upperKey),
  );
  unassessed.sort(
    (x, y) => cmp(x.theme, y.theme) || cmp(x.code, y.code) || cmp(x.key ?? '', y.key ?? ''),
  );
  return {
    version: THEME_BREAKPOINT_COLLISIONS_VERSION,
    evidence: 'static_tool',
    collisions,
    unassessed,
  };
}
