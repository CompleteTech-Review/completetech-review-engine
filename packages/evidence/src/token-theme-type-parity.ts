/** Offline validation of design token terminal type parity across themes at one revision. */
export const TOKEN_THEME_TYPE_PARITY_VERSION = '1.0.0';

const MAX_THEMES = 500;
const MAX_TOKENS = 20_000;
const MAX_USAGES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;

export interface TokenThemeTypeParityToken {
  readonly key: string;
  readonly alias?: string;
  readonly type?: string;
}

export interface TokenThemeTypeParityTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly TokenThemeTypeParityToken[];
}

export interface TokenThemeTypeParityUsage {
  readonly file: string;
  readonly line: number;
  readonly key: string;
}

export interface TokenThemeTypeParityInput {
  readonly referenceTheme: string;
  readonly themes: readonly TokenThemeTypeParityTheme[];
  readonly usages: readonly TokenThemeTypeParityUsage[];
}

export type TokenThemeTypeParityReason =
  | 'missing-reference-theme'
  | 'missing-reference'
  | 'unknown-reference'
  | 'alias-cycle'
  | 'missing-type';

export interface TokenThemeTypeParityDiagnostic {
  readonly code: 'type-mismatch' | 'unknown-parity';
  readonly evidenceLevel: 'static_tool';
  readonly visualTestingClaimed: false;
  readonly referenceTheme: string;
  readonly referenceThemeFile?: string;
  readonly theme: string;
  readonly themeFile?: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly reference?: string;
  readonly referenceTerminalKey?: string;
  readonly terminalKey?: string;
  readonly referenceType?: string;
  readonly actualType?: string;
  readonly reason?: TokenThemeTypeParityReason;
}

export interface TokenThemeTypeParityResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly visualTestingClaimed: false;
  readonly referenceTheme: string;
  readonly diagnostics: readonly TokenThemeTypeParityDiagnostic[];
}

interface NormalizedToken {
  readonly alias?: string;
  readonly type?: string;
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedToken>;
}

type Resolution =
  | {
      readonly status: 'resolved';
      readonly themeFile: string;
      readonly terminalKey: string;
      readonly type: string;
    }
  | {
      readonly status: 'missing-type';
      readonly themeFile: string;
      readonly terminalKey: string;
    }
  | {
      readonly status: 'missing-reference' | 'unknown-reference' | 'alias-cycle';
      readonly themeFile: string;
      readonly reference: string;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function resolveInTheme(
  theme: NormalizedTheme,
  key: string,
  budget: { steps: number },
): Resolution {
  const visited = new Set<string>();
  let reference = key;
  while (true) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    if (visited.has(reference)) {
      return { status: 'alias-cycle', themeFile: theme.file, reference };
    }
    const token = theme.tokens.get(reference);
    if (!token) {
      return {
        status: theme.complete ? 'missing-reference' : 'unknown-reference',
        themeFile: theme.file,
        reference,
      };
    }
    visited.add(reference);
    if (token.alias === undefined) {
      if (token.type === undefined) {
        return { status: 'missing-type', themeFile: theme.file, terminalKey: reference };
      }
      return {
        status: 'resolved',
        themeFile: theme.file,
        terminalKey: reference,
        type: token.type,
      };
    }
    reference = token.alias;
  }
}

function makeUnknownDiagnostic(
  referenceTheme: string,
  referenceThemeFile: string | undefined,
  themeName: string,
  usage: TokenThemeTypeParityUsage,
  resolution: Exclude<Resolution, { readonly status: 'resolved' }>,
): TokenThemeTypeParityDiagnostic {
  const base: TokenThemeTypeParityDiagnostic = {
    code: 'unknown-parity',
    evidenceLevel: 'static_tool',
    visualTestingClaimed: false,
    referenceTheme,
    ...(referenceThemeFile !== undefined ? { referenceThemeFile } : {}),
    theme: themeName,
    themeFile: resolution.themeFile,
    file: usage.file,
    line: usage.line,
    key: usage.key,
    reason: resolution.status,
  };
  if (resolution.status === 'missing-type') {
    return { ...base, terminalKey: resolution.terminalKey };
  }
  return { ...base, reference: resolution.reference };
}

export function validateTokenThemeTypeParity(
  input: TokenThemeTypeParityInput,
): TokenThemeTypeParityResult {
  if (
    !isObject(input) ||
    !Array.isArray(input.themes) ||
    input.themes.length > MAX_THEMES ||
    !Array.isArray(input.usages) ||
    input.usages.length > MAX_USAGES
  ) {
    throw new Error('invalid input');
  }

  let characters = 0;
  let tokenCount = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH) {
      throw new Error('invalid label');
    }
    characters += value.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
  }

  checkLabel(input.referenceTheme);
  const referenceThemeName = input.referenceTheme;

  const themes = new Map<string, NormalizedTheme>();
  for (const theme of input.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens)) {
      throw new Error('invalid theme');
    }
    checkLabel(theme.name);
    checkLabel(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    tokenCount += theme.tokens.length;
    if (tokenCount > MAX_TOKENS) throw new Error('resource limit');
    const tokens = new Map<string, NormalizedToken>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      checkLabel(token.key);
      if (token.alias !== undefined) checkLabel(token.alias);
      if (token.type !== undefined) checkLabel(token.type);
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        ...(token.type !== undefined ? { type: token.type } : {}),
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }

  const usages = new Map<string, TokenThemeTypeParityUsage>();
  for (const usage of input.usages) {
    if (!isObject(usage)) throw new Error('invalid usage');
    checkLabel(usage.file);
    checkLabel(usage.key);
    if (typeof usage.line !== 'number' || !Number.isSafeInteger(usage.line) || usage.line < 1) {
      throw new Error('invalid line');
    }
    const normalized: TokenThemeTypeParityUsage = {
      file: usage.file,
      line: usage.line,
      key: usage.key,
    };
    usages.set(JSON.stringify([normalized.file, normalized.line, normalized.key]), normalized);
  }

  const orderedThemes = [...themes].sort(([a], [b]) => compareStrings(a, b));
  const orderedUsages = [...usages].sort(([a], [b]) => compareStrings(a, b));
  const referenceTheme = themes.get(referenceThemeName);
  const diagnostics: TokenThemeTypeParityDiagnostic[] = [];
  const budget = { steps: 0 };

  for (const [, usage] of orderedUsages) {
    if (!referenceTheme) {
      diagnostics.push({
        code: 'unknown-parity',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: referenceThemeName,
        theme: referenceThemeName,
        file: usage.file,
        line: usage.line,
        key: usage.key,
        reason: 'missing-reference-theme',
      });
      continue;
    }

    const referenceResolution = resolveInTheme(referenceTheme, usage.key, budget);
    if (referenceResolution.status !== 'resolved') {
      diagnostics.push(
        makeUnknownDiagnostic(
          referenceThemeName,
          referenceTheme.file,
          referenceThemeName,
          usage,
          referenceResolution,
        ),
      );
    }

    for (const [themeName, theme] of orderedThemes) {
      if (themeName === referenceThemeName) continue;
      const targetResolution = resolveInTheme(theme, usage.key, budget);
      if (targetResolution.status !== 'resolved') {
        diagnostics.push(
          makeUnknownDiagnostic(
            referenceThemeName,
            referenceTheme.file,
            themeName,
            usage,
            targetResolution,
          ),
        );
        continue;
      }
      if (referenceResolution.status !== 'resolved') continue;
      if (targetResolution.type !== referenceResolution.type) {
        diagnostics.push({
          code: 'type-mismatch',
          evidenceLevel: 'static_tool',
          visualTestingClaimed: false,
          referenceTheme: referenceThemeName,
          referenceThemeFile: referenceTheme.file,
          theme: themeName,
          themeFile: theme.file,
          file: usage.file,
          line: usage.line,
          key: usage.key,
          referenceTerminalKey: referenceResolution.terminalKey,
          terminalKey: targetResolution.terminalKey,
          referenceType: referenceResolution.type,
          actualType: targetResolution.type,
        });
      }
    }
  }

  return {
    validatorVersion: TOKEN_THEME_TYPE_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    visualTestingClaimed: false,
    referenceTheme: referenceThemeName,
    diagnostics,
  };
}
