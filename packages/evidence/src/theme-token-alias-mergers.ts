/** Offline detection of design token alias mergers within each complete theme. */
export const THEME_TOKEN_ALIAS_MERGERS_VERSION = '1.0.0';

const MAX_THEMES_PER_SIDE = 500;
const MAX_TOKENS_PER_SIDE = 20_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_RESOLUTION_STEPS = 1_000_000;
const MAX_OUTPUT_GROUPS = 5_000;
const MAX_OUTPUT_PARTITIONS = 20_000;
const MAX_OUTPUT_MEMBERS = 20_000;
const MAX_OUTPUT_UNRESOLVED = 5_000;

export interface ThemeTokenAliasMergerSourceLocation {
  readonly file: string;
  readonly line: number;
}

export interface ThemeTokenAliasMergerToken {
  readonly key: string;
  readonly alias?: string;
  readonly value?: string;
  readonly file: string;
  readonly line: number;
}

export interface ThemeTokenAliasMergerTheme {
  readonly name: string;
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: readonly ThemeTokenAliasMergerToken[];
}

export interface ThemeTokenAliasMergerInventory {
  readonly themes: readonly ThemeTokenAliasMergerTheme[];
}

export interface ThemeTokenAliasMergersInput {
  readonly before: ThemeTokenAliasMergerInventory;
  readonly after: ThemeTokenAliasMergerInventory;
}

export interface ThemeTokenAliasMergerMember {
  readonly key: string;
  readonly beforeSource: ThemeTokenAliasMergerSourceLocation;
  readonly afterSource: ThemeTokenAliasMergerSourceLocation;
}

export interface ThemeTokenAliasMergerPreviousPartition {
  readonly beforeTerminalKey: string;
  readonly beforeTerminalSource: ThemeTokenAliasMergerSourceLocation;
  readonly members: readonly ThemeTokenAliasMergerMember[];
}

export interface ThemeTokenAliasMergerDiagnostic {
  readonly code: 'alias-targets-merged';
  readonly evidenceLevel: 'static_tool';
  readonly visualTestingClaimed: false;
  readonly theme: string;
  readonly beforeThemeFile: string;
  readonly afterThemeFile: string;
  readonly afterTerminalKey: string;
  readonly afterTerminalSource: ThemeTokenAliasMergerSourceLocation;
  readonly partitions: readonly ThemeTokenAliasMergerPreviousPartition[];
}

export interface ThemeTokenAliasMergerSkippedTheme {
  readonly theme: string;
  readonly reason: 'missing-before' | 'missing-after' | 'incomplete-before' | 'incomplete-after';
}

export interface ThemeTokenAliasMergerUnresolved {
  readonly theme: string;
  readonly side: 'before' | 'after';
  readonly key: string;
  readonly source: ThemeTokenAliasMergerSourceLocation;
  readonly reason: 'missing-reference' | 'alias-cycle';
  readonly reference: string;
}

export interface ThemeTokenAliasMergersResult {
  readonly comparatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly visualTestingClaimed: false;
  readonly diagnostics: readonly ThemeTokenAliasMergerDiagnostic[];
  readonly skippedThemes: readonly ThemeTokenAliasMergerSkippedTheme[];
  readonly unresolved: readonly ThemeTokenAliasMergerUnresolved[];
}

interface NormalizedToken {
  readonly alias?: string;
  readonly source: ThemeTokenAliasMergerSourceLocation;
}

interface NormalizedTheme {
  readonly file: string;
  readonly complete: boolean;
  readonly tokens: Map<string, NormalizedToken>;
}

type Resolution =
  | {
      readonly status: 'resolved';
      readonly terminalKey: string;
      readonly terminalSource: ThemeTokenAliasMergerSourceLocation;
    }
  | {
      readonly status: 'missing-reference' | 'alias-cycle';
      readonly reference: string;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function buildInventory(
  inventory: ThemeTokenAliasMergerInventory,
  checkLabel: (value: unknown) => asserts value is string,
): Map<string, NormalizedTheme> {
  if (
    !isObject(inventory) ||
    !Array.isArray(inventory.themes) ||
    inventory.themes.length > MAX_THEMES_PER_SIDE
  ) {
    throw new Error('invalid input');
  }
  const themes = new Map<string, NormalizedTheme>();
  let tokenCount = 0;
  for (const theme of inventory.themes) {
    if (!isObject(theme) || typeof theme.complete !== 'boolean' || !Array.isArray(theme.tokens)) {
      throw new Error('invalid theme');
    }
    checkLabel(theme.name);
    checkLabel(theme.file);
    if (themes.has(theme.name)) throw new Error('duplicate theme');
    tokenCount += theme.tokens.length;
    if (tokenCount > MAX_TOKENS_PER_SIDE) throw new Error('resource limit');
    const tokens = new Map<string, NormalizedToken>();
    for (const token of theme.tokens) {
      if (!isObject(token)) throw new Error('invalid token');
      checkLabel(token.key);
      checkLabel(token.file);
      if (typeof token.line !== 'number' || !Number.isSafeInteger(token.line) || token.line < 1) {
        throw new Error('invalid line');
      }
      if (token.alias !== undefined) checkLabel(token.alias);
      if (token.value !== undefined) checkLabel(token.value);
      if (token.alias !== undefined && token.value !== undefined) {
        throw new Error('ambiguous token');
      }
      if (tokens.has(token.key)) throw new Error('duplicate token');
      tokens.set(token.key, {
        ...(token.alias !== undefined ? { alias: token.alias } : {}),
        source: { file: token.file, line: token.line },
      });
    }
    themes.set(theme.name, { file: theme.file, complete: theme.complete, tokens });
  }
  return themes;
}

function resolveWithMemo(
  theme: NormalizedTheme,
  startKey: string,
  memo: Map<string, Resolution>,
  budget: { steps: number },
): Resolution {
  const cached = memo.get(startKey);
  if (cached) return cached;

  const path: string[] = [];
  const inPath = new Set<string>();
  let current = startKey;
  let outcome: Resolution;

  while (true) {
    if (++budget.steps > MAX_RESOLUTION_STEPS) throw new Error('resource limit');
    const existing = memo.get(current);
    if (existing) {
      outcome = existing;
      break;
    }
    if (inPath.has(current)) {
      outcome = { status: 'alias-cycle', reference: current };
      break;
    }
    const token = theme.tokens.get(current);
    if (!token) {
      outcome = { status: 'missing-reference', reference: current };
      break;
    }
    if (token.alias === undefined) {
      outcome = { status: 'resolved', terminalKey: current, terminalSource: token.source };
      memo.set(current, outcome);
      break;
    }
    inPath.add(current);
    path.push(current);
    current = token.alias;
  }

  for (const node of path) {
    memo.set(node, outcome);
  }
  return outcome;
}

export function compareThemeTokenAliasMergers(
  input: ThemeTokenAliasMergersInput,
): ThemeTokenAliasMergersResult {
  if (!isObject(input) || !isObject(input.before) || !isObject(input.after)) {
    throw new Error('invalid input');
  }
  let characters = 0;
  function checkLabel(value: unknown): asserts value is string {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > MAX_LABEL_LENGTH ||
      hasControlCharacter(value)
    ) {
      throw new Error('invalid label');
    }
    characters += value.length;
    if (characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');
  }

  const beforeThemes = buildInventory(input.before, checkLabel);
  const afterThemes = buildInventory(input.after, checkLabel);

  const allThemeNames = [...new Set([...beforeThemes.keys(), ...afterThemes.keys()])].sort(
    compareStrings,
  );
  const diagnostics: ThemeTokenAliasMergerDiagnostic[] = [];
  const skippedThemes: ThemeTokenAliasMergerSkippedTheme[] = [];
  const unresolved: ThemeTokenAliasMergerUnresolved[] = [];
  const budget = { steps: 0 };

  let outputPartitions = 0;
  let outputMembers = 0;

  for (const themeName of allThemeNames) {
    const beforeTheme = beforeThemes.get(themeName);
    const afterTheme = afterThemes.get(themeName);
    if (!beforeTheme) {
      skippedThemes.push({ theme: themeName, reason: 'missing-before' });
      continue;
    }
    if (!afterTheme) {
      skippedThemes.push({ theme: themeName, reason: 'missing-after' });
      continue;
    }
    if (!beforeTheme.complete) {
      skippedThemes.push({ theme: themeName, reason: 'incomplete-before' });
      continue;
    }
    if (!afterTheme.complete) {
      skippedThemes.push({ theme: themeName, reason: 'incomplete-after' });
      continue;
    }

    const beforeMemo = new Map<string, Resolution>();
    const afterMemo = new Map<string, Resolution>();
    const retainedKeys = [...beforeTheme.tokens.keys()]
      .filter((key) => afterTheme.tokens.has(key))
      .sort(compareStrings);

    interface GroupBucket {
      readonly afterTerminalSource: ThemeTokenAliasMergerSourceLocation;
      readonly partitions: Map<
        string,
        {
          readonly beforeTerminalSource: ThemeTokenAliasMergerSourceLocation;
          readonly members: ThemeTokenAliasMergerMember[];
        }
      >;
    }
    const groups = new Map<string, GroupBucket>();

    for (const key of retainedKeys) {
      const beforeToken = beforeTheme.tokens.get(key)!;
      const afterToken = afterTheme.tokens.get(key)!;
      const beforeResolution = resolveWithMemo(beforeTheme, key, beforeMemo, budget);
      const afterResolution = resolveWithMemo(afterTheme, key, afterMemo, budget);

      if (beforeResolution.status !== 'resolved') {
        if (unresolved.length >= MAX_OUTPUT_UNRESOLVED) throw new Error('resource limit');
        unresolved.push({
          theme: themeName,
          side: 'before',
          key,
          source: beforeToken.source,
          reason: beforeResolution.status,
          reference: beforeResolution.reference,
        });
      }
      if (afterResolution.status !== 'resolved') {
        if (unresolved.length >= MAX_OUTPUT_UNRESOLVED) throw new Error('resource limit');
        unresolved.push({
          theme: themeName,
          side: 'after',
          key,
          source: afterToken.source,
          reason: afterResolution.status,
          reference: afterResolution.reference,
        });
      }
      if (beforeResolution.status !== 'resolved' || afterResolution.status !== 'resolved') {
        continue;
      }

      let group = groups.get(afterResolution.terminalKey);
      if (!group) {
        group = {
          afterTerminalSource: afterResolution.terminalSource,
          partitions: new Map(),
        };
        groups.set(afterResolution.terminalKey, group);
      }
      let partition = group.partitions.get(beforeResolution.terminalKey);
      if (!partition) {
        partition = {
          beforeTerminalSource: beforeResolution.terminalSource,
          members: [],
        };
        group.partitions.set(beforeResolution.terminalKey, partition);
      }
      partition.members.push({
        key,
        beforeSource: beforeToken.source,
        afterSource: afterToken.source,
      });
    }

    const mergedTargets = [...groups.keys()].sort(compareStrings);
    for (const afterTerminalKey of mergedTargets) {
      const group = groups.get(afterTerminalKey)!;
      if (group.partitions.size < 2) continue;
      if (diagnostics.length >= MAX_OUTPUT_GROUPS) throw new Error('resource limit');
      outputPartitions += group.partitions.size;
      if (outputPartitions > MAX_OUTPUT_PARTITIONS) throw new Error('resource limit');

      const partitions: ThemeTokenAliasMergerPreviousPartition[] = [];
      for (const beforeTerminalKey of [...group.partitions.keys()].sort(compareStrings)) {
        const partition = group.partitions.get(beforeTerminalKey)!;
        outputMembers += partition.members.length;
        if (outputMembers > MAX_OUTPUT_MEMBERS) throw new Error('resource limit');
        partitions.push({
          beforeTerminalKey,
          beforeTerminalSource: partition.beforeTerminalSource,
          members: partition.members,
        });
      }

      diagnostics.push({
        code: 'alias-targets-merged',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        theme: themeName,
        beforeThemeFile: beforeTheme.file,
        afterThemeFile: afterTheme.file,
        afterTerminalKey,
        afterTerminalSource: group.afterTerminalSource,
        partitions,
      });
    }
  }

  unresolved.sort(
    (a, b) =>
      compareStrings(a.theme, b.theme) ||
      compareStrings(a.side, b.side) ||
      compareStrings(a.key, b.key),
  );

  return {
    comparatorVersion: THEME_TOKEN_ALIAS_MERGERS_VERSION,
    evidenceLevel: 'static_tool',
    visualTestingClaimed: false,
    diagnostics,
    skippedThemes,
    unresolved,
  };
}
