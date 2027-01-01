/** Offline comparison of caller-resolved composite token fields against use requirements. */
export const DESIGN_TOKEN_COMPOSITE_FIELDS_VERSION = '1.0.0';

const MAX_THEMES_PER_SIDE = 500;
const MAX_TOKENS_PER_SIDE = 20_000;
const MAX_USAGES = 5_000;
const MAX_REQUIREMENTS = 20_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;

export interface DesignTokenCompositeField {
  readonly name: string;
  readonly type: string;
}

export interface DesignTokenCompositeToken {
  readonly key: string;
  readonly alias?: string;
  readonly type?: string;
  readonly fields?: readonly DesignTokenCompositeField[];
}

export interface DesignTokenCompositeTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly DesignTokenCompositeToken[];
}

export interface DesignTokenCompositeInventory {
  readonly themes: readonly DesignTokenCompositeTheme[];
}

export interface DesignTokenCompositeRequirement {
  readonly component: string;
  readonly expectedType: string;
}

export interface DesignTokenCompositeUsage {
  readonly theme: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly expectedType: string;
  readonly requirements: readonly DesignTokenCompositeRequirement[];
}

export interface DesignTokenCompositeFieldsInput {
  readonly before: DesignTokenCompositeInventory;
  readonly after: DesignTokenCompositeInventory;
  readonly usages: readonly DesignTokenCompositeUsage[];
}

export interface DesignTokenCompositeFieldDiagnostic {
  readonly code: 'required-component-removed' | 'required-component-type-mismatch';
  readonly theme: string;
  readonly themeFile: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly beforeTerminalKey: string;
  readonly afterTerminalKey: string;
  readonly expectedType: string;
  readonly component: string;
  readonly beforeComponentType: string;
  readonly afterComponentType?: string;
}

export interface DesignTokenCompositeFieldsUnresolved {
  readonly code:
    | 'unknown-theme'
    | 'incomplete-theme'
    | 'missing-reference'
    | 'alias-cycle'
    | 'missing-type'
    | 'unsupported-composite-type'
    | 'missing-fields';
  readonly side: 'before' | 'after';
  readonly theme: string;
  readonly themeFile?: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly reference?: string;
}

export interface DesignTokenCompositeFieldsResult {
  readonly comparatorVersion: string;
  readonly diagnostics: readonly DesignTokenCompositeFieldDiagnostic[];
  readonly unresolved: readonly DesignTokenCompositeFieldsUnresolved[];
}

interface NormalizedToken {
  readonly alias?: string;
  readonly type?: string;
  readonly fields?: Map<string, string>;
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedToken>;
}

type Resolution =
  | {
      readonly ok: true;
      readonly themeFile: string;
      readonly terminalKey: string;
      readonly type: string;
      readonly fields: Map<string, string>;
    }
  | {
      readonly ok: false;
      readonly code: DesignTokenCompositeFieldsUnresolved['code'];
      readonly themeFile?: string;
      readonly reference?: string;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareDesignTokenCompositeFields(
  input: DesignTokenCompositeFieldsInput,
): DesignTokenCompositeFieldsResult {
  if (
    !isObject(input) ||
    !isObject(input.before) ||
    !isObject(input.after) ||
    !Array.isArray(input.usages) ||
    input.usages.length > MAX_USAGES
  ) {
    throw new Error('invalid input');
  }
  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_LABEL_LENGTH)
      throw new Error('invalid label');
    characters += value.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
  }
  function buildInventory(inventory: DesignTokenCompositeInventory): Map<string, NormalizedTheme> {
    if (!Array.isArray(inventory.themes) || inventory.themes.length > MAX_THEMES_PER_SIDE)
      throw new Error('invalid input');
    const themes = new Map<string, NormalizedTheme>();
    let count = 0;
    for (const theme of inventory.themes) {
      if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens))
        throw new Error('invalid theme');
      checkLabel(theme.name);
      checkLabel(theme.file);
      if (themes.has(theme.name)) throw new Error('duplicate theme');
      count += theme.tokens.length;
      if (count > MAX_TOKENS_PER_SIDE) throw new Error('resource limit');
      const tokens = new Map<string, NormalizedToken>();
      for (const token of theme.tokens) {
        if (!isObject(token)) throw new Error('invalid token');
        checkLabel(token.key);
        if (token.alias !== undefined) checkLabel(token.alias);
        if (token.type !== undefined) checkLabel(token.type);
        if (tokens.has(token.key)) throw new Error('duplicate token');
        let fields: Map<string, string> | undefined;
        if (token.fields !== undefined) {
          if (!Array.isArray(token.fields)) throw new Error('invalid fields');
          fields = new Map();
          for (const field of token.fields) {
            if (!isObject(field)) throw new Error('invalid component');
            checkLabel(field.name);
            checkLabel(field.type);
            if (fields.has(field.name)) throw new Error('duplicate component');
            fields.set(field.name, field.type);
          }
        }
        tokens.set(token.key, {
          ...(token.alias !== undefined ? { alias: token.alias } : {}),
          ...(token.type !== undefined ? { type: token.type } : {}),
          ...(fields !== undefined ? { fields } : {}),
        });
      }
      themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
    }
    return themes;
  }
  const beforeThemes = buildInventory(input.before);
  const afterThemes = buildInventory(input.after);

  const usages = new Map<string, DesignTokenCompositeUsage>();
  let requirementCount = 0;
  for (const usage of input.usages) {
    if (!isObject(usage) || !Array.isArray(usage.requirements)) throw new Error('invalid usage');
    checkLabel(usage.theme);
    checkLabel(usage.file);
    checkLabel(usage.key);
    checkLabel(usage.expectedType);
    if (typeof usage.line !== 'number' || !Number.isSafeInteger(usage.line) || usage.line < 1)
      throw new Error('invalid line');
    const requirements = new Map<string, string>();
    for (const requirement of usage.requirements) {
      if (!isObject(requirement)) throw new Error('invalid requirement');
      checkLabel(requirement.component);
      checkLabel(requirement.expectedType);
      requirementCount += 1;
      if (requirementCount > MAX_REQUIREMENTS) throw new Error('resource limit');
      const old = requirements.get(requirement.component);
      if (old !== undefined && old !== requirement.expectedType)
        throw new Error('conflicting requirement');
      requirements.set(requirement.component, requirement.expectedType);
    }
    const normalized = {
      theme: usage.theme,
      file: usage.file,
      line: usage.line,
      key: usage.key,
      expectedType: usage.expectedType,
      requirements: [...requirements]
        .sort(([a], [b]) => compareText(a, b))
        .map(([component, expectedType]) => ({ component, expectedType })),
    };
    const coordinate = JSON.stringify([usage.theme, usage.file, usage.line, usage.key]);
    const old = usages.get(coordinate);
    if (
      old &&
      (old.expectedType !== normalized.expectedType ||
        JSON.stringify(old.requirements) !== JSON.stringify(normalized.requirements))
    )
      throw new Error('conflicting usage');
    usages.set(coordinate, normalized);
  }

  const budget = { steps: 0 };
  function resolve(
    themes: Map<string, NormalizedTheme>,
    themeName: string,
    key: string,
  ): Resolution {
    const theme = themes.get(themeName);
    if (!theme) return { ok: false, code: 'unknown-theme' };
    const visited = new Set<string>();
    let reference = key;
    while (true) {
      if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
      if (visited.has(reference))
        return { ok: false, code: 'alias-cycle', themeFile: theme.file, reference };
      const token = theme.tokens.get(reference);
      if (!token) return { ok: false, code: 'missing-reference', themeFile: theme.file, reference };
      visited.add(reference);
      if (token.alias !== undefined) {
        reference = token.alias;
        continue;
      }
      if (!theme.complete)
        return { ok: false, code: 'incomplete-theme', themeFile: theme.file, reference };
      if (token.type === undefined)
        return { ok: false, code: 'missing-type', themeFile: theme.file, reference };
      if (token.type !== 'typography' && token.type !== 'shadow')
        return { ok: false, code: 'unsupported-composite-type', themeFile: theme.file, reference };
      if (!token.fields)
        return { ok: false, code: 'missing-fields', themeFile: theme.file, reference };
      return {
        ok: true,
        themeFile: theme.file,
        terminalKey: reference,
        type: token.type,
        fields: token.fields,
      };
    }
  }

  const diagnostics: DesignTokenCompositeFieldDiagnostic[] = [];
  const unresolved: DesignTokenCompositeFieldsUnresolved[] = [];
  for (const [, usage] of [...usages].sort(([a], [b]) => compareText(a, b))) {
    const before = resolve(beforeThemes, usage.theme, usage.key);
    const after = resolve(afterThemes, usage.theme, usage.key);
    for (const [side, result] of [
      ['before', before],
      ['after', after],
    ] as const) {
      if (!result.ok)
        unresolved.push({
          code: result.code,
          side,
          theme: usage.theme,
          ...(result.themeFile ? { themeFile: result.themeFile } : {}),
          file: usage.file,
          line: usage.line,
          key: usage.key,
          ...(result.reference ? { reference: result.reference } : {}),
        });
    }
    if (
      !before.ok ||
      !after.ok ||
      before.type !== usage.expectedType ||
      after.type !== usage.expectedType
    )
      continue;
    for (const requirement of usage.requirements) {
      const beforeType = before.fields.get(requirement.component);
      const afterType = after.fields.get(requirement.component);
      if (beforeType !== requirement.expectedType) continue;
      if (afterType === undefined)
        diagnostics.push({
          code: 'required-component-removed',
          theme: usage.theme,
          themeFile: after.themeFile,
          file: usage.file,
          line: usage.line,
          key: usage.key,
          beforeTerminalKey: before.terminalKey,
          afterTerminalKey: after.terminalKey,
          expectedType: requirement.expectedType,
          component: requirement.component,
          beforeComponentType: beforeType,
        });
      else if (afterType !== requirement.expectedType)
        diagnostics.push({
          code: 'required-component-type-mismatch',
          theme: usage.theme,
          themeFile: after.themeFile,
          file: usage.file,
          line: usage.line,
          key: usage.key,
          beforeTerminalKey: before.terminalKey,
          afterTerminalKey: after.terminalKey,
          expectedType: requirement.expectedType,
          component: requirement.component,
          beforeComponentType: beforeType,
          afterComponentType: afterType,
        });
    }
  }
  diagnostics.sort((a, b) =>
    compareText(
      JSON.stringify([a.theme, a.file, a.line, a.key, a.component]),
      JSON.stringify([b.theme, b.file, b.line, b.key, b.component]),
    ),
  );
  unresolved.sort((a, b) =>
    compareText(
      JSON.stringify([a.theme, a.file, a.line, a.key, a.side]),
      JSON.stringify([b.theme, b.file, b.line, b.key, b.side]),
    ),
  );
  return { comparatorVersion: DESIGN_TOKEN_COMPOSITE_FIELDS_VERSION, diagnostics, unresolved };
}
