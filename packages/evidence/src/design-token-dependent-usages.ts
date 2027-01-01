import type { DesignTokenInput } from './design-token-references.js';

/** A bounded list of explicitly changed token declarations in the supplied inventories. */
export interface DesignTokenDependentUsagesInput extends DesignTokenInput {
  readonly changedTokens: readonly {
    readonly theme: string;
    readonly key: string;
  }[];
}

export type DesignTokenDependentUsageDiagnostic =
  | {
      readonly code: 'potential-impact';
      readonly theme: string;
      readonly themeFile: string;
      readonly changedKey: string;
      readonly file: string;
      readonly line: number;
      readonly key: string;
      readonly path: readonly string[];
    }
  | {
      readonly code: 'incomplete-theme' | 'missing-reference' | 'alias-cycle' | 'unknown-theme';
      readonly theme: string;
      readonly themeFile?: string;
      readonly changedKey: string;
    };

const MAX_CHANGED_TOKENS = 5_000;
const MAX_THEMES = 500;
const MAX_TOKENS = 20_000;
const MAX_USAGES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_TRAVERSAL_STEPS = 1_000_000;

interface ThemeIndex {
  readonly file: string;
  readonly complete: boolean;
  readonly aliases: Map<string, string | undefined>;
  readonly dependents: Map<string, string[]>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Finds declaration-level potential impact without parsing CSS or rendering themes. */
export function findDesignTokenDependentUsages(input: DesignTokenDependentUsagesInput): {
  readonly diagnostics: readonly DesignTokenDependentUsageDiagnostic[];
} {
  if (
    !isObject(input) ||
    !Array.isArray(input.themes) ||
    input.themes.length > MAX_THEMES ||
    !Array.isArray(input.usages) ||
    input.usages.length > MAX_USAGES ||
    !Array.isArray(input.changedTokens) ||
    input.changedTokens.length > MAX_CHANGED_TOKENS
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

  const themes = new Map<string, ThemeIndex>();
  let tokenCount = 0;
  for (const theme of input.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens))
      throw new Error('invalid theme');
    checkLabel(theme.name);
    checkLabel(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    tokenCount += theme.tokens.length;
    if (tokenCount > MAX_TOKENS) throw new Error('resource limit');
    const aliases = new Map<string, string | undefined>();
    const dependents = new Map<string, string[]>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      checkLabel(token.key);
      if (token.alias !== undefined) checkLabel(token.alias);
      if (aliases.has(token.key)) throw new Error('duplicate token');
      aliases.set(token.key, token.alias as string | undefined);
      if (typeof token.alias === 'string') {
        const sources = dependents.get(token.alias) ?? [];
        sources.push(token.key);
        dependents.set(token.alias, sources);
      }
    }
    for (const sources of dependents.values()) sources.sort(compare);
    themes.set(theme.name, { file: theme.file, complete: theme.complete, aliases, dependents });
  }

  const usages = new Map<string, DesignTokenInput['usages'][number]>();
  for (const usage of input.usages) {
    if (!isObject(usage)) throw new Error('invalid usage');
    checkLabel(usage.theme);
    checkLabel(usage.file);
    checkLabel(usage.key);
    if (!Number.isSafeInteger(usage.line) || (usage.line as number) < 1)
      throw new Error('invalid line');
    const normalized = {
      theme: usage.theme,
      file: usage.file,
      line: usage.line as number,
      key: usage.key,
    };
    usages.set(
      JSON.stringify([normalized.theme, normalized.file, normalized.line, normalized.key]),
      normalized,
    );
  }

  const changes = new Map<string, { theme: string; key: string }>();
  for (const changed of input.changedTokens) {
    if (!isObject(changed)) throw new Error('invalid changed token');
    checkLabel(changed.theme);
    checkLabel(changed.key);
    const normalized = { theme: changed.theme, key: changed.key };
    changes.set(JSON.stringify([normalized.theme, normalized.key]), normalized);
  }

  const sortedUsages = [...usages.values()].sort((a, b) =>
    compare(
      JSON.stringify([a.theme, a.file, a.line, a.key]),
      JSON.stringify([b.theme, b.file, b.line, b.key]),
    ),
  );
  const diagnostics: DesignTokenDependentUsageDiagnostic[] = [];
  let steps = 0;
  for (const { theme: themeName, key: changedKey } of [...changes.values()].sort((a, b) =>
    compare(JSON.stringify([a.theme, a.key]), JSON.stringify([b.theme, b.key])),
  )) {
    const theme = themes.get(themeName);
    if (!theme) {
      diagnostics.push({ code: 'unknown-theme', theme: themeName, changedKey });
      continue;
    }
    if (!theme.complete) {
      diagnostics.push({
        code: 'incomplete-theme',
        theme: themeName,
        themeFile: theme.file,
        changedKey,
      });
      continue;
    }

    const chain = new Set<string>();
    let cursor = changedKey;
    let cyclic = false;
    while (theme.aliases.has(cursor)) {
      if (++steps > MAX_TRAVERSAL_STEPS) throw new Error('resource limit');
      if (chain.has(cursor)) {
        diagnostics.push({
          code: 'alias-cycle',
          theme: themeName,
          themeFile: theme.file,
          changedKey,
        });
        cyclic = true;
        break;
      }
      chain.add(cursor);
      const alias = theme.aliases.get(cursor);
      if (alias === undefined) break;
      cursor = alias;
    }
    if (cyclic) continue;
    if (!chain.has(cursor) && !theme.aliases.has(cursor)) {
      diagnostics.push({
        code: 'missing-reference',
        theme: themeName,
        themeFile: theme.file,
        changedKey,
      });
      continue;
    }
    if (cursor === '') continue;

    const reversePaths = new Map<string, string[]>();
    const queue: string[] = [changedKey];
    reversePaths.set(changedKey, [changedKey]);
    for (let index = 0; index < queue.length; index++) {
      const target = queue[index]!;
      for (const dependent of theme.dependents.get(target) ?? []) {
        if (++steps > MAX_TRAVERSAL_STEPS) throw new Error('resource limit');
        if (reversePaths.has(dependent)) continue;
        reversePaths.set(dependent, [dependent, ...reversePaths.get(target)!]);
        queue.push(dependent);
      }
    }
    for (const usage of sortedUsages) {
      if (usage.theme !== themeName) continue;
      const path = reversePaths.get(usage.key);
      if (!path) continue;
      diagnostics.push({
        code: 'potential-impact',
        theme: themeName,
        themeFile: theme.file,
        changedKey,
        file: usage.file,
        line: usage.line,
        key: usage.key,
        path,
      });
    }
  }
  diagnostics.sort((a, b) =>
    compare(
      JSON.stringify([
        a.theme,
        a.changedKey,
        a.code,
        'file' in a ? a.file : '',
        'line' in a ? a.line : 0,
        'key' in a ? a.key : '',
      ]),
      JSON.stringify([
        b.theme,
        b.changedKey,
        b.code,
        'file' in b ? b.file : '',
        'line' in b ? b.line : 0,
        'key' in b ? b.key : '',
      ]),
    ),
  );
  return { diagnostics };
}
