/** Offline comparison of exact declared font weight coverage for normalized token usages. */
export const THEME_TYPEFACE_WEIGHT_COVERAGE_VERSION = '1.0.0';

const MAX_THEMES = 500;
const MAX_FACES = 20_000;
const MAX_USAGES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;

export interface ThemeTypefaceFace {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly family: string;
  readonly style: string;
  readonly weights: readonly number[];
  readonly variableRange?: readonly [number, number];
}

export interface ThemeTypefaceTheme {
  readonly name: string;
  readonly complete: boolean;
  readonly faces: readonly ThemeTypefaceFace[];
}

export interface ThemeTypefaceInventory {
  readonly complete: boolean;
  readonly themes: readonly ThemeTypefaceTheme[];
}

export interface ThemeTypefaceUsageSide {
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly token: string;
  /** Null or omitted means the caller could not resolve the family. */
  readonly family: string | null;
  readonly style: string;
  readonly weight: number;
}

export interface ThemeTypefaceUsage {
  readonly id: string;
  readonly before: ThemeTypefaceUsageSide;
  readonly after: ThemeTypefaceUsageSide;
}

export interface ThemeTypefaceWeightCoverageInput {
  readonly before: ThemeTypefaceInventory;
  readonly after: ThemeTypefaceInventory;
  readonly usages: readonly ThemeTypefaceUsage[];
}

export interface ThemeTypefaceChangedSource {
  readonly kind: 'face' | 'token';
  readonly id: string;
}

export interface ThemeTypefaceWeightCoverageDiagnostic extends ThemeTypefaceUsageSide {
  readonly usage: string;
  readonly changed: readonly ThemeTypefaceChangedSource[];
}

export interface ThemeTypefaceWeightCoverageUnresolved {
  readonly usage: string;
  readonly side: 'before' | 'after';
  readonly code:
    'unresolved-family' | 'unknown-theme' | 'incomplete-inventory' | 'incomplete-theme';
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly token: string;
}

export interface ThemeTypefaceWeightCoverageResult {
  readonly comparatorVersion: string;
  readonly diagnostics: readonly ThemeTypefaceWeightCoverageDiagnostic[];
  readonly unresolved: readonly ThemeTypefaceWeightCoverageUnresolved[];
}

interface NormalizedTheme {
  readonly complete: boolean;
  readonly faces: Map<string, ThemeTypefaceFace>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNumber(a: number, b: number): number {
  return a - b;
}

function covers(face: ThemeTypefaceFace, usage: ThemeTypefaceUsageSide): boolean {
  if (face.family !== usage.family || face.style !== usage.style) return false;
  if (face.weights.includes(usage.weight)) return true;
  return (
    face.variableRange !== undefined &&
    usage.weight >= face.variableRange[0] &&
    usage.weight <= face.variableRange[1]
  );
}

/** Compare normalized usage requests with exact same-theme declared static weights and variable ranges. */
export function compareThemeTypefaceWeightCoverage(
  input: ThemeTypefaceWeightCoverageInput,
): ThemeTypefaceWeightCoverageResult {
  if (!isObject(input) || !Array.isArray(input.usages) || input.usages.length > MAX_USAGES) {
    throw new Error('invalid input');
  }
  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH) {
      throw new Error('invalid label');
    }
    characters += value.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
  }
  const build = (inventory: ThemeTypefaceInventory): Map<string, NormalizedTheme> => {
    if (
      !isObject(inventory) ||
      typeof inventory.complete !== 'boolean' ||
      !Array.isArray(inventory.themes) ||
      inventory.themes.length > MAX_THEMES
    )
      throw new Error('invalid input');
    let faceCount = 0;
    const themes = new Map<string, NormalizedTheme>();
    for (const theme of inventory.themes) {
      if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.faces))
        throw new Error('invalid theme');
      checkLabel(theme.name);
      if (themes.has(theme.name)) throw new Error('duplicate theme');
      faceCount += theme.faces.length;
      if (faceCount > MAX_FACES) throw new Error('resource limit');
      const faces = new Map<string, ThemeTypefaceFace>();
      for (const face of theme.faces) {
        if (!isObject(face) || !Array.isArray(face.weights)) throw new Error('invalid face');
        checkLabel(face.id);
        checkLabel(face.file);
        checkLabel(face.family);
        checkLabel(face.style);
        if (!Number.isSafeInteger(face.line) || (face.line as number) < 1)
          throw new Error('invalid line');
        if (faces.has(face.id)) throw new Error('duplicate face');
        const weights: number[] = [];
        for (const weight of face.weights) {
          if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 1 || weight > 1000)
            throw new Error('invalid weight');
          if (weights.includes(weight)) throw new Error('duplicate weight');
          weights.push(weight);
        }
        let variableRange: readonly [number, number] | undefined;
        if (face.variableRange !== undefined) {
          if (!Array.isArray(face.variableRange) || face.variableRange.length !== 2)
            throw new Error('invalid variable range');
          const [minimum, maximum] = face.variableRange;
          if (
            typeof minimum !== 'number' ||
            typeof maximum !== 'number' ||
            !Number.isFinite(minimum) ||
            !Number.isFinite(maximum) ||
            minimum < 1 ||
            maximum > 1000 ||
            minimum > maximum
          )
            throw new Error('invalid variable range');
          variableRange = [minimum, maximum];
        }
        faces.set(face.id, {
          id: face.id,
          file: face.file,
          line: face.line as number,
          family: face.family,
          style: face.style,
          weights,
          ...(variableRange ? { variableRange } : {}),
        });
      }
      themes.set(theme.name, { complete: theme.complete, faces });
    }
    return themes;
  };
  const before = build(input.before);
  const after = build(input.after);
  const identities = new Set<string>();
  for (const usage of input.usages) {
    if (!isObject(usage) || !isObject(usage.before) || !isObject(usage.after))
      throw new Error('invalid usage');
    checkLabel(usage.id);
    if (identities.has(usage.id)) throw new Error('duplicate usage');
    identities.add(usage.id);
    for (const side of [usage.before, usage.after]) {
      checkLabel(side.theme);
      checkLabel(side.file);
      checkLabel(side.token);
      if (side.family !== null && side.family !== undefined) checkLabel(side.family);
      checkLabel(side.style);
      if (!Number.isSafeInteger(side.line) || (side.line as number) < 1)
        throw new Error('invalid line');
      if (
        typeof side.weight !== 'number' ||
        !Number.isFinite(side.weight) ||
        side.weight < 1 ||
        side.weight > 1000
      )
        throw new Error('invalid weight');
    }
  }

  const diagnostics: ThemeTypefaceWeightCoverageDiagnostic[] = [];
  const unresolved: ThemeTypefaceWeightCoverageUnresolved[] = [];
  const source = (
    inventory: ThemeTypefaceInventory,
    themes: Map<string, NormalizedTheme>,
    side: ThemeTypefaceUsageSide,
    usage: ThemeTypefaceUsage,
    which: 'before' | 'after',
  ) => {
    let code: ThemeTypefaceWeightCoverageUnresolved['code'] | undefined;
    if (!inventory.complete) code = 'incomplete-inventory';
    else if (side.family === null || side.family === undefined) code = 'unresolved-family';
    else if (!themes.has(side.theme)) code = 'unknown-theme';
    else if (!themes.get(side.theme)!.complete) code = 'incomplete-theme';
    if (code)
      unresolved.push({
        usage: usage.id,
        side: which,
        code,
        theme: side.theme,
        file: side.file,
        line: side.line,
        token: side.token,
      });
    return code ? undefined : themes.get(side.theme)!.faces;
  };
  for (const usage of input.usages) {
    const oldFaces = source(input.before, before, usage.before, usage, 'before');
    const newFaces = source(input.after, after, usage.after, usage, 'after');
    if (
      !oldFaces ||
      !newFaces ||
      ![...oldFaces.values()].some((face) => covers(face, usage.before))
    )
      continue;
    if ([...newFaces.values()].some((face) => covers(face, usage.after))) continue;
    const changed: ThemeTypefaceChangedSource[] = [];
    const oldTheme = before.get(usage.before.theme);
    const newTheme = after.get(usage.after.theme);
    const faceIds = new Set([...(oldTheme?.faces.keys() ?? []), ...(newTheme?.faces.keys() ?? [])]);
    for (const id of [...faceIds].sort(compareText)) {
      const oldFace = oldTheme?.faces.get(id);
      const newFace = newTheme?.faces.get(id);
      if (
        JSON.stringify(oldFace) !== JSON.stringify(newFace) &&
        ((oldFace && covers(oldFace, usage.before)) || (newFace && covers(newFace, usage.after)))
      ) {
        changed.push({ kind: 'face', id });
      }
    }
    if (
      usage.before.theme !== usage.after.theme ||
      usage.before.token !== usage.after.token ||
      usage.before.family !== usage.after.family ||
      usage.before.style !== usage.after.style ||
      usage.before.weight !== usage.after.weight
    ) {
      changed.push({ kind: 'token', id: usage.after.token });
    }
    diagnostics.push({ usage: usage.id, ...usage.after, family: usage.after.family!, changed });
  }
  diagnostics.sort(
    (a, b) =>
      compareText(a.theme, b.theme) ||
      compareText(a.file, b.file) ||
      compareNumber(a.line, b.line) ||
      compareText(a.token, b.token) ||
      compareText(a.usage, b.usage),
  );
  unresolved.sort((a, b) => compareText(a.usage, b.usage) || compareText(a.side, b.side));
  return { comparatorVersion: THEME_TYPEFACE_WEIGHT_COVERAGE_VERSION, diagnostics, unresolved };
}
