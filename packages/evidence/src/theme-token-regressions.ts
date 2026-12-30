import {
  validateDesignTokenReferences,
  type DesignTokenDiagnostic,
  type DesignTokenInput,
} from './design-token-references.js';

export interface ThemeTokenSnapshot {
  readonly themes: DesignTokenInput['themes'];
  readonly usages: readonly (DesignTokenInput['usages'][number] & { readonly usageId: string })[];
}

export interface ThemeTokenRegression {
  readonly usageId: string;
  readonly status: 'new' | 'preexisting' | 'unresolved';
  readonly before?: DesignTokenDiagnostic;
  readonly head?: DesignTokenDiagnostic;
}

export interface ThemeTokenRegressionResult {
  readonly validatorVersion: string;
  readonly evidenceCeiling: 'static_tool';
  readonly regressions: readonly ThemeTokenRegression[];
  readonly unknownThemes: readonly { readonly side: 'before' | 'head'; readonly usageId: string }[];
  readonly incompleteInventory: readonly {
    readonly side: 'before' | 'head';
    readonly theme: string;
    readonly file: string;
  }[];
}

/** Compare two complete usage snapshots without treating uncertainty as resolution. */
export function compareThemeTokenReferences(
  before: ThemeTokenSnapshot,
  head: ThemeTokenSnapshot,
): ThemeTokenRegressionResult {
  const evaluate = (snapshot: ThemeTokenSnapshot) => {
    if (!snapshot || !Array.isArray(snapshot.usages)) throw new Error('invalid input');
    if (snapshot.usages.length > 5000) throw new Error('resource limit');
    const ids = new Set<string>();
    for (const usage of snapshot.usages) {
      if (!usage || typeof usage.usageId !== 'string' || !usage.usageId.trim())
        throw new Error('invalid usage identity');
      if (ids.has(usage.usageId)) throw new Error('duplicate usage identity');
      ids.add(usage.usageId);
    }
    const checked = validateDesignTokenReferences({
      themes: snapshot.themes,
      usages: snapshot.usages,
    });
    const byLocation = new Map<string, DesignTokenDiagnostic>();
    for (const diagnostic of checked.diagnostics) {
      byLocation.set(
        JSON.stringify([diagnostic.theme, diagnostic.file, diagnostic.line, diagnostic.key]),
        diagnostic,
      );
    }
    const diagnostics = new Map(
      snapshot.usages.flatMap((usage) => {
        const diagnostic = byLocation.get(
          JSON.stringify([usage.theme, usage.file, usage.line, usage.key]),
        );
        return diagnostic ? [[usage.usageId, diagnostic] as const] : [];
      }),
    );
    return { diagnostics, usages: new Map(snapshot.usages.map((usage) => [usage.usageId, usage])) };
  };

  const prior = evaluate(before);
  const current = evaluate(head);
  const unknownThemes: { side: 'before' | 'head'; usageId: string }[] = [];
  const incompleteInventory: { side: 'before' | 'head'; theme: string; file: string }[] = [];
  for (const [side, snapshot] of [
    ['before', before],
    ['head', head],
  ] as const) {
    const themeNames = new Set(snapshot.themes.map((theme) => theme.name));
    for (const usage of snapshot.usages) {
      if (!themeNames.has(usage.theme)) unknownThemes.push({ side, usageId: usage.usageId });
    }
    for (const theme of snapshot.themes) {
      if (!theme.complete) incompleteInventory.push({ side, theme: theme.name, file: theme.file });
    }
  }
  const regressions: ThemeTokenRegression[] = [];
  for (const [usageId, usage] of current.usages) {
    const diagnostic = current.diagnostics.get(usageId);
    if (!diagnostic) continue;
    const oldUsage = prior.usages.get(usageId);
    const oldDiagnostic = prior.diagnostics.get(usageId);
    if (!oldUsage) {
      if (diagnostic.code === 'missing-reference' || diagnostic.code === 'alias-cycle')
        regressions.push({ usageId, status: 'new', head: diagnostic });
      else regressions.push({ usageId, status: 'unresolved', head: diagnostic });
      continue;
    }
    if (oldUsage.theme !== usage.theme || oldUsage.key !== usage.key) {
      if (diagnostic.code === 'missing-reference' || diagnostic.code === 'alias-cycle')
        regressions.push({
          usageId,
          status: 'new',
          ...(oldDiagnostic ? { before: oldDiagnostic } : {}),
          head: diagnostic,
        });
      else
        regressions.push({
          usageId,
          status: 'unresolved',
          ...(oldDiagnostic ? { before: oldDiagnostic } : {}),
          head: diagnostic,
        });
      continue;
    }
    if (!oldDiagnostic) {
      if (diagnostic.code === 'missing-reference' || diagnostic.code === 'alias-cycle')
        regressions.push({ usageId, status: 'new', head: diagnostic });
      else regressions.push({ usageId, status: 'unresolved', head: diagnostic });
      continue;
    }
    if (diagnostic.code === 'unknown-reference' || diagnostic.code === 'unknown-theme') {
      regressions.push({ usageId, status: 'unresolved', before: oldDiagnostic, head: diagnostic });
      continue;
    }
    const sameFailure =
      oldDiagnostic.code === diagnostic.code && oldDiagnostic.reference === diagnostic.reference;
    regressions.push({
      usageId,
      status: sameFailure ? 'preexisting' : 'new',
      before: oldDiagnostic,
      head: diagnostic,
    });
  }
  regressions.sort((a, b) => (a.usageId < b.usageId ? -1 : a.usageId > b.usageId ? 1 : 0));
  unknownThemes.sort((a, b) =>
    a.side === b.side ? (a.usageId < b.usageId ? -1 : 1) : a.side === 'before' ? -1 : 1,
  );
  incompleteInventory.sort((a, b) =>
    a.side === b.side
      ? a.theme < b.theme
        ? -1
        : a.theme > b.theme
          ? 1
          : a.file < b.file
            ? -1
            : 1
      : a.side === 'before'
        ? -1
        : 1,
  );
  return {
    validatorVersion: '1.0.0',
    evidenceCeiling: 'static_tool',
    regressions,
    unknownThemes,
    incompleteInventory,
  };
}
