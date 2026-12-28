/** Offline validation of already normalized references and theme inventories. */
export interface DesignTokenInput {
  readonly themes: readonly {
    readonly name: string;
    readonly file: string;
    readonly complete: boolean;
    readonly tokens: readonly { readonly key: string; readonly alias?: string }[];
  }[];
  readonly usages: readonly {
    readonly theme: string;
    readonly file: string;
    readonly line: number;
    readonly key: string;
  }[];
}

export interface DesignTokenDiagnostic {
  readonly code: 'missing-reference' | 'unknown-reference' | 'unknown-theme' | 'alias-cycle';
  readonly theme: string;
  readonly themeFile?: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly reference?: string;
}

export function validateDesignTokenReferences(input: DesignTokenInput): {
  readonly validatorVersion: string;
  readonly diagnostics: readonly DesignTokenDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.themes) ||
    input.themes.length > 500 ||
    !Array.isArray(input.usages) ||
    input.usages.length > 5000
  )
    throw new Error('invalid input');
  let characters = 0;
  let tokenCount = 0;
  function label(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !value.trim() || value.length > 1024)
      throw new Error('invalid label');
    characters += value.length;
    if (characters > 1000000) throw new Error('resource limit');
  }
  const themes = new Map<
    string,
    { file: string; complete: boolean; tokens: Map<string, string | undefined> }
  >();
  for (const theme of input.themes) {
    if (!theme || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens))
      throw new Error('invalid theme');
    label(theme.name);
    label(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    tokenCount += theme.tokens.length;
    if (tokenCount > 20000) throw new Error('resource limit');
    const tokens = new Map<string, string | undefined>();
    for (const token of theme.tokens) {
      if (!token) throw new Error('invalid token');
      label(token.key);
      if (token.alias !== undefined) label(token.alias);
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, token.alias);
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  const usages = new Map<string, DesignTokenInput['usages'][number]>();
  for (const usage of input.usages) {
    if (!usage) throw new Error('invalid usage');
    label(usage.theme);
    label(usage.file);
    label(usage.key);
    if (!Number.isSafeInteger(usage.line) || usage.line < 1) throw new Error('invalid line');
    usages.set(JSON.stringify([usage.theme, usage.file, usage.line, usage.key]), usage);
  }
  const diagnostics: DesignTokenDiagnostic[] = [];
  let steps = 0;
  for (const [, usage] of [...usages].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const { theme: name, file, line, key } = usage;
    const theme = themes.get(name);
    if (!theme) {
      diagnostics.push({ code: 'unknown-theme', theme: name, file, line, key });
      continue;
    }
    const visited = new Set<string>();
    let reference = key;
    while (true) {
      if (++steps > 1000000) throw new Error('resource limit');
      let code: DesignTokenDiagnostic['code'] | undefined;
      if (visited.has(reference)) code = 'alias-cycle';
      else if (!theme.tokens.has(reference))
        code = theme.complete ? 'missing-reference' : 'unknown-reference';
      if (code) {
        diagnostics.push({ code, theme: name, themeFile: theme.file, file, line, key, reference });
        break;
      }
      visited.add(reference);
      const alias = theme.tokens.get(reference);
      if (alias === undefined) break;
      reference = alias;
    }
  }
  return { validatorVersion: '1.0.0', diagnostics };
}
