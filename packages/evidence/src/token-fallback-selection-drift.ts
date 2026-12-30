/** Offline comparison of effective design token fallback selection across two revisions. */
import {
  evaluateDesignTokenFallbacks,
  type DesignTokenFallbackInput,
  type DesignTokenFallbackResult,
  type DesignTokenFallbackUsage,
} from './design-token-fallbacks.js';

export const TOKEN_FALLBACK_SELECTION_DRIFT_VERSION = '1.0.0';

const MAX_USAGES = 5_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;

export interface TokenFallbackDriftUsage extends DesignTokenFallbackUsage {
  readonly id: string;
}

export interface TokenFallbackDriftRevision {
  readonly themes: DesignTokenFallbackInput['themes'];
  readonly usages: readonly TokenFallbackDriftUsage[];
}

export interface TokenFallbackSelectionDriftInput {
  readonly base: TokenFallbackDriftRevision;
  readonly head: TokenFallbackDriftRevision;
}

export interface TokenFallbackSide {
  readonly status: DesignTokenFallbackResult['status'];
  readonly themeFile?: string;
  readonly file: string;
  readonly line: number;
  readonly key: string;
  readonly fallbackIndex?: number;
  readonly sourceFile?: string;
  readonly sourceLine?: number;
  readonly reference?: string;
}

export type TokenFallbackDriftClassification =
  | 'fallback-substituted'
  | 'primary-lost'
  | 'primary-restored'
  | 'chain-exhausted'
  | 'fallback-recovered'
  | 'uncertain';

export interface TokenFallbackDriftFinding {
  readonly classification: TokenFallbackDriftClassification;
  readonly theme: string;
  readonly id: string;
  readonly base: TokenFallbackSide;
  readonly head: TokenFallbackSide;
}

export interface TokenFallbackSelectionDriftReport {
  readonly comparatorVersion: string;
  readonly evaluatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly findings: readonly TokenFallbackDriftFinding[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function coordinateKey(theme: string, file: string, line: number, key: string): string {
  return JSON.stringify([theme, file, line, key]);
}

function identityKey(theme: string, id: string): string {
  return JSON.stringify([theme, id]);
}

function toSide(result: DesignTokenFallbackResult): TokenFallbackSide {
  const side: {
    status: DesignTokenFallbackResult['status'];
    themeFile?: string;
    file: string;
    line: number;
    key: string;
    fallbackIndex?: number;
    sourceFile?: string;
    sourceLine?: number;
    reference?: string;
  } = {
    status: result.status,
    file: result.file,
    line: result.line,
    key: result.key,
  };
  if (result.themeFile !== undefined) side.themeFile = result.themeFile;
  if ('fallbackIndex' in result && result.fallbackIndex !== undefined) {
    side.fallbackIndex = result.fallbackIndex;
  }
  if ('sourceFile' in result && result.sourceFile !== undefined) {
    side.sourceFile = result.sourceFile;
  }
  if ('sourceLine' in result && result.sourceLine !== undefined) {
    side.sourceLine = result.sourceLine;
  }
  if ('reference' in result) {
    side.reference = result.reference;
  }
  return side;
}

function evaluateRevision(
  revision: TokenFallbackDriftRevision,
  budget: { characters: number },
): {
  readonly evaluatorVersion: string;
  readonly byIdentity: ReadonlyMap<
    string,
    { readonly theme: string; readonly id: string; readonly result: DesignTokenFallbackResult }
  >;
} {
  if (
    !isObject(revision) ||
    !Array.isArray(revision.themes) ||
    !Array.isArray(revision.usages) ||
    revision.usages.length > MAX_USAGES
  ) {
    throw new Error('invalid input');
  }

  const seenIdentities = new Set<string>();
  const evaluatorUsages: DesignTokenFallbackUsage[] = [];
  const entries: {
    readonly identity: string;
    readonly theme: string;
    readonly id: string;
    readonly coord: string;
  }[] = [];

  for (const usage of revision.usages) {
    if (!isObject(usage as unknown)) throw new Error('invalid usage');
    if (typeof usage.id !== 'string' || !usage.id.trim() || usage.id.length > MAX_LABEL_LENGTH) {
      throw new Error('invalid label');
    }
    budget.characters += usage.id.length;
    if (budget.characters > MAX_TOTAL_CHARACTERS) throw new Error('resource limit');

    if (
      typeof usage.theme !== 'string' ||
      !usage.theme.trim() ||
      usage.theme.length > MAX_LABEL_LENGTH
    ) {
      throw new Error('invalid label');
    }

    const identity = identityKey(usage.theme, usage.id);
    if (seenIdentities.has(identity)) throw new Error('duplicate usage identity');
    seenIdentities.add(identity);

    const evaluatorUsage: DesignTokenFallbackUsage = {
      theme: usage.theme,
      file: usage.file,
      line: usage.line,
      key: usage.key,
      fallbacks: usage.fallbacks,
    };
    evaluatorUsages.push(evaluatorUsage);
    entries.push({
      identity,
      theme: usage.theme,
      id: usage.id,
      coord: coordinateKey(usage.theme, usage.file, usage.line, usage.key),
    });
  }

  const evaluated = evaluateDesignTokenFallbacks({
    themes: revision.themes,
    usages: evaluatorUsages,
  });

  const byCoord = new Map<string, DesignTokenFallbackResult>();
  for (const result of evaluated.results) {
    byCoord.set(coordinateKey(result.theme, result.file, result.line, result.key), result);
  }

  const byIdentity = new Map<
    string,
    { readonly theme: string; readonly id: string; readonly result: DesignTokenFallbackResult }
  >();
  for (const entry of entries) {
    const result = byCoord.get(entry.coord);
    if (!result) throw new Error('missing evaluated usage');
    byIdentity.set(entry.identity, { theme: entry.theme, id: entry.id, result });
  }

  return { evaluatorVersion: evaluated.evaluatorVersion, byIdentity };
}

function classifyDrift(
  base: DesignTokenFallbackResult,
  head: DesignTokenFallbackResult,
): TokenFallbackDriftClassification | undefined {
  if (base.status === 'uncertain' || head.status === 'uncertain') {
    return 'uncertain';
  }
  if (base.status === 'primary' && head.status === 'primary') {
    return undefined;
  }
  if (base.status === 'exhausted' && head.status === 'exhausted') {
    return undefined;
  }
  if (base.status === 'primary') {
    return 'primary-lost';
  }
  if (head.status === 'primary') {
    return 'primary-restored';
  }
  if (head.status === 'exhausted') {
    return 'chain-exhausted';
  }
  if (base.status === 'exhausted') {
    return 'fallback-recovered';
  }
  if (base.status === 'fallback' && head.status === 'fallback') {
    return base.reference === head.reference ? undefined : 'fallback-substituted';
  }
  if (base.status === 'literal-fallback' && head.status === 'literal-fallback') {
    return undefined;
  }
  return 'fallback-substituted';
}

export function compareTokenFallbackSelectionDrift(
  input: TokenFallbackSelectionDriftInput,
): TokenFallbackSelectionDriftReport {
  if (!isObject(input)) throw new Error('invalid input');

  const budget = { characters: 0 };
  const base = evaluateRevision(input.base, budget);
  const head = evaluateRevision(input.head, budget);

  const matchedKeys = [...base.byIdentity.keys()]
    .filter((key) => head.byIdentity.has(key))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const findings: TokenFallbackDriftFinding[] = [];
  for (const key of matchedKeys) {
    const baseEntry = base.byIdentity.get(key)!;
    const headEntry = head.byIdentity.get(key)!;
    const classification = classifyDrift(baseEntry.result, headEntry.result);
    if (!classification) continue;
    findings.push({
      classification,
      theme: baseEntry.theme,
      id: baseEntry.id,
      base: toSide(baseEntry.result),
      head: toSide(headEntry.result),
    });
  }

  return {
    comparatorVersion: TOKEN_FALLBACK_SELECTION_DRIFT_VERSION,
    evaluatorVersion: head.evaluatorVersion,
    evidenceLevel: 'static_tool',
    findings,
  };
}
