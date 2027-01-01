/**
 * Offline comparison of ordered feature-alternative fallback chains across
 * retained browser targets using caller-supplied normalized inputs and pinned
 * synthetic support tables.
 */
import {
  BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION,
  checkBrowserCompoundFeatureSupport,
  type BrowserCompoundBlockingPrerequisite,
  type BrowserCompoundOperation,
  type CompoundOperationStatus,
} from './browser-compound-feature-support.js';
import {
  BROWSER_SUPPORT_CHECK_VERSION,
  checkBrowserSupport,
  type BrowserSupportInput,
  type BrowserSupportSource,
  type BrowserTarget,
  type FeatureUsage,
} from './browser-support-check.js';

export const BROWSER_TARGET_FALLBACK_CHAIN_LOSS_VERSION = '1.0.0';

const MAX_ITEMS = 1000;
const MAX_RESULTS = 10_000;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface BrowserFallbackAlternative {
  readonly id: string;
  /**
   * Caller-declared feature checks that determine whether runtime control flow
   * selects this alternative. Every declared test must be supported on the
   * target for this alternative to be selected.
   */
  readonly selectionTests: readonly FeatureUsage[];
  /**
   * Explicitly marks an unconditional fallback branch (such as an `else`
   * branch). Must only be `true` when `selectionTests` is empty. When omitted
   * or `false`, empty `selectionTests` yields an unknown selection result
   * rather than vacuous selection.
   */
  readonly unconditional?: boolean;
  /**
   * Caller-declared implementation requirements (primary implementation APIs
   * and required companion features) that must all be supported on the same
   * target for the selected alternative to be usable.
   */
  readonly implementationRequirements: readonly FeatureUsage[];
}

export interface BrowserFallbackChain {
  readonly id: string;
  /** Caller-supplied ordered list of alternatives evaluated from index 0. */
  readonly alternatives: readonly BrowserFallbackAlternative[];
}

export interface BrowserFallbackChainSnapshot {
  readonly chains: readonly BrowserFallbackChain[];
  readonly targets: readonly BrowserTarget[];
  readonly table?: BrowserSupportInput['table'];
  /** Optional pinned revision; a mismatch keeps snapshot evaluations unresolved. */
  readonly expectedTableRevision?: string;
}

export interface BrowserTargetFallbackChainLossInput {
  readonly before: BrowserFallbackChainSnapshot;
  readonly after: BrowserFallbackChainSnapshot;
}

export type FallbackSelectionStatus = 'selected' | 'not-selected' | 'unknown';

export interface EvaluatedFallbackAlternative {
  readonly id: string;
  readonly index: number;
  readonly unconditional: boolean;
  readonly selectionTests: readonly FeatureUsage[];
  readonly implementationRequirements: readonly FeatureUsage[];
  readonly selectionStatus: FallbackSelectionStatus;
  readonly implementationStatus: CompoundOperationStatus;
  readonly usable: boolean;
  readonly selectionBlockingPrerequisites: readonly BrowserCompoundBlockingPrerequisite[];
  readonly implementationBlockingPrerequisites: readonly BrowserCompoundBlockingPrerequisite[];
}

export type ChainTargetStatus =
  | 'usable'
  | 'shadowed-incompatible'
  | 'incompatible-no-usable-fallback'
  | 'exhausted'
  | 'unresolved';

export type ChainTargetUnresolvedReason =
  | 'table-revision-mismatch'
  | 'empty-alternatives'
  | 'unknown-selection'
  | 'unresolved-implementation'
  | 'unresolved-later-alternative';

export interface ChainTargetEvaluation {
  readonly status: ChainTargetStatus;
  readonly reason: ChainTargetUnresolvedReason | null;
  readonly selectedAlternative: EvaluatedFallbackAlternative | null;
  /**
   * First alternative in the chain that is usable on this target. When the
   * chain is `usable`, this is `selectedAlternative`; when shadowed, this is
   * the first entry in `laterUsableAlternatives`.
   */
  readonly firstUsableAlternative: EvaluatedFallbackAlternative | null;
  readonly laterUsableAlternatives: readonly EvaluatedFallbackAlternative[];
  readonly unknownSelectionAlternative: EvaluatedFallbackAlternative | null;
}

export interface ShadowingSelector {
  readonly alternativeId: string;
  readonly alternativeIndex: number;
  readonly unconditional: boolean;
  readonly selectionTests: readonly FeatureUsage[];
}

export type BrowserFallbackChainComparisonStatus =
  | 'fallback-chain-loss'
  | 'unchanged-shadowed'
  | 'unchanged-usable'
  | 'equivalent-usable'
  | 'switched-usable'
  | 'recovered-usable'
  | 'usable-after-unresolved'
  | 'unusable-without-fallback'
  | 'unresolved';

export type ComparisonUnresolvedReason =
  ChainTargetUnresolvedReason | 'unresolved-before' | 'unmatched-before-chain';

export interface BrowserFallbackChainComparison {
  readonly chainId: string;
  readonly target: BrowserTarget;
  readonly status: BrowserFallbackChainComparisonStatus;
  readonly reason: ComparisonUnresolvedReason | null;
  readonly before: ChainTargetEvaluation | null;
  readonly after: ChainTargetEvaluation;
  readonly shadowingSelector: ShadowingSelector | null;
  readonly missingCompanionRequirements: readonly BrowserCompoundBlockingPrerequisite[];
  readonly laterUsableAlternatives: readonly EvaluatedFallbackAlternative[];
}

export interface BrowserFallbackChainLossFinding extends BrowserFallbackChainComparison {
  readonly status: 'fallback-chain-loss';
  readonly reason: null;
  readonly shadowingSelector: ShadowingSelector;
  readonly firstUsableAfter: EvaluatedFallbackAlternative;
}

export interface BrowserTargetFallbackChainLossResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_TARGET_FALLBACK_CHAIN_LOSS_VERSION;
    readonly compoundCheckVersion: typeof BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly beforeTableRevision: string | null;
    readonly afterTableRevision: string | null;
    readonly beforeTableRevisionMatches: boolean;
    readonly afterTableRevisionMatches: boolean;
    readonly evidenceLevel: 'static_tool';
  };
  readonly retainedTargets: readonly BrowserTarget[];
  readonly losses: readonly BrowserFallbackChainLossFinding[];
  readonly unchangedShadowed: readonly BrowserFallbackChainComparison[];
  readonly usable: readonly BrowserFallbackChainComparison[];
  readonly unusableWithoutFallback: readonly BrowserFallbackChainComparison[];
  readonly unresolved: readonly BrowserFallbackChainComparison[];
}

interface NormalizedAlternative {
  readonly id: string;
  readonly index: number;
  readonly unconditional: boolean;
  readonly selectionTests: readonly FeatureUsage[];
  readonly implementationRequirements: readonly FeatureUsage[];
  readonly selectionFeatureSet: readonly string[];
  readonly implementationFeatureSet: readonly string[];
}

interface NormalizedChain {
  readonly id: string;
  readonly alternatives: readonly NormalizedAlternative[];
}

interface NormalizedSnapshot {
  readonly chains: readonly NormalizedChain[];
  readonly chainsById: ReadonlyMap<string, NormalizedChain>;
  readonly targets: readonly BrowserTarget[];
  readonly targetKeys: ReadonlySet<string>;
  readonly table: BrowserSupportInput['table'];
  readonly expectedTableRevision: string | undefined;
  readonly tableRevision: string | null;
  readonly tableRevisionMatches: boolean;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER_PATTERN.test(value);
}

function isDenseArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) return false;
  }
  return true;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareTargets(left: BrowserTarget, right: BrowserTarget): number {
  return compareStrings(left.browser, right.browser) || compareStrings(left.version, right.version);
}

function targetKey(target: BrowserTarget): string {
  return JSON.stringify([target.browser, target.version]);
}

function cloneSource(source: BrowserSupportSource): BrowserSupportSource {
  return {
    repository: source.repository,
    revision: source.revision,
    path: source.path,
    line: source.line,
  };
}

function cloneUsage(usage: FeatureUsage): FeatureUsage {
  return {
    feature: usage.feature,
    source: cloneSource(usage.source),
  };
}

function validateSource(value: unknown): BrowserSupportSource {
  if (
    !isObject(value) ||
    !isIdentifier(value.repository) ||
    !isIdentifier(value.revision) ||
    typeof value.path !== 'string' ||
    value.path.length === 0 ||
    value.path.length > 512 ||
    value.path.startsWith('/') ||
    /^[A-Za-z]:/.test(value.path) ||
    value.path.includes('\\') ||
    /(?:^|\/)\.\.(?:\/|$)/.test(value.path) ||
    /\p{Cc}/u.test(value.path) ||
    typeof value.line !== 'number' ||
    !Number.isSafeInteger(value.line) ||
    value.line <= 0
  ) {
    return invalid();
  }
  return {
    repository: value.repository,
    revision: value.revision,
    path: value.path,
    line: value.line,
  };
}

function validateUsageList(value: unknown): FeatureUsage[] {
  if (!isDenseArray(value) || value.length > MAX_ITEMS) return invalid();
  const usages: FeatureUsage[] = [];
  for (const item of value) {
    if (!isObject(item) || !isIdentifier(item.feature)) return invalid();
    usages.push({
      feature: item.feature,
      source: validateSource(item.source),
    });
  }
  return usages;
}

function canonicalFeatureSet(usages: readonly FeatureUsage[]): string[] {
  return [...new Set(usages.map((usage) => usage.feature))].sort(compareStrings);
}

function arraysEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function areAlternativesEquivalent(
  left: EvaluatedFallbackAlternative,
  right: EvaluatedFallbackAlternative,
): boolean {
  return (
    left.unconditional === right.unconditional &&
    arraysEqual(
      canonicalFeatureSet(left.selectionTests),
      canonicalFeatureSet(right.selectionTests),
    ) &&
    arraysEqual(
      canonicalFeatureSet(left.implementationRequirements),
      canonicalFeatureSet(right.implementationRequirements),
    )
  );
}

function normalizeSnapshot(raw: unknown): NormalizedSnapshot {
  if (
    !isObject(raw) ||
    !isDenseArray(raw.chains) ||
    !isDenseArray(raw.targets) ||
    raw.chains.length > MAX_ITEMS ||
    raw.targets.length > MAX_ITEMS ||
    (raw.expectedTableRevision !== undefined && !isIdentifier(raw.expectedTableRevision))
  ) {
    return invalid();
  }

  const targetKeys = new Set<string>();
  const targets: BrowserTarget[] = [];
  for (const item of raw.targets) {
    if (!isObject(item) || !isIdentifier(item.browser) || !isIdentifier(item.version)) {
      return invalid();
    }
    const target: BrowserTarget = { browser: item.browser, version: item.version };
    const key = targetKey(target);
    if (targetKeys.has(key)) continue;
    targetKeys.add(key);
    targets.push(target);
  }

  const chainsById = new Map<string, NormalizedChain>();
  const chains: NormalizedChain[] = [];
  let totalAlternatives = 0;
  let totalRequirements = 0;

  for (const rawChain of raw.chains) {
    if (
      !isObject(rawChain) ||
      !isIdentifier(rawChain.id) ||
      chainsById.has(rawChain.id) ||
      !isDenseArray(rawChain.alternatives) ||
      rawChain.alternatives.length > MAX_ITEMS
    ) {
      return invalid();
    }

    const altIds = new Set<string>();
    const alternatives: NormalizedAlternative[] = [];
    for (let index = 0; index < rawChain.alternatives.length; index += 1) {
      const rawAlt = rawChain.alternatives[index];
      if (
        !isObject(rawAlt) ||
        !isIdentifier(rawAlt.id) ||
        altIds.has(rawAlt.id) ||
        (rawAlt.unconditional !== undefined && typeof rawAlt.unconditional !== 'boolean')
      ) {
        return invalid();
      }
      altIds.add(rawAlt.id);

      const selectionTests = validateUsageList(rawAlt.selectionTests);
      const unconditional = rawAlt.unconditional === true;
      if (unconditional && selectionTests.length > 0) return invalid();

      const implementationRequirements = validateUsageList(rawAlt.implementationRequirements);
      totalAlternatives += 1;
      totalRequirements += selectionTests.length + implementationRequirements.length;
      if (totalAlternatives > MAX_ITEMS) return invalid();

      alternatives.push({
        id: rawAlt.id,
        index,
        unconditional,
        selectionTests,
        implementationRequirements,
        selectionFeatureSet: canonicalFeatureSet(selectionTests),
        implementationFeatureSet: canonicalFeatureSet(implementationRequirements),
      });
    }

    const normalizedChain: NormalizedChain = { id: rawChain.id, alternatives };
    chains.push(normalizedChain);
    chainsById.set(normalizedChain.id, normalizedChain);
  }

  if (totalRequirements * Math.max(1, raw.targets.length) > MAX_RESULTS) {
    return invalid();
  }

  const rawTable = raw.table;
  if (rawTable !== undefined) {
    if (!isObject(rawTable) || !isDenseArray(rawTable.entries)) return invalid();
    for (const entry of rawTable.entries) {
      if (isObject(entry) && entry.flags !== undefined && !isDenseArray(entry.flags)) {
        return invalid();
      }
    }
  }

  // Validate table structure and bounds using the shared support check even
  // when there are no chains or no retained targets.
  const typedTable = rawTable as NonNullable<BrowserSupportInput['table']> | undefined;
  const tableValidation = checkBrowserSupport({
    usages: [],
    targets: [],
    ...(typedTable === undefined ? {} : { table: typedTable }),
  });

  const tableRevision = tableValidation.provenance.tableRevision;
  const expectedTableRevision = raw.expectedTableRevision;
  const tableRevisionMatches =
    expectedTableRevision === undefined || tableRevision === expectedTableRevision;

  return {
    chains,
    chainsById,
    targets,
    targetKeys,
    table: typedTable,
    expectedTableRevision,
    tableRevision,
    tableRevisionMatches,
  };
}

function toSelectionStatus(
  unconditional: boolean,
  compoundStatus: CompoundOperationStatus | undefined,
): FallbackSelectionStatus {
  if (unconditional) return 'selected';
  if (compoundStatus === 'supported') return 'selected';
  if (compoundStatus === 'incompatible') return 'not-selected';
  return 'unknown';
}

function clonePrerequisite(
  item: BrowserCompoundBlockingPrerequisite,
): BrowserCompoundBlockingPrerequisite {
  return {
    feature: item.feature,
    source: cloneSource(item.source),
    target: item.target ? { browser: item.target.browser, version: item.target.version } : null,
    status: item.status,
    reason: item.reason,
    flags: [...item.flags],
    tableRevision: item.tableRevision,
  };
}

function evaluateSnapshotChains(
  snapshot: NormalizedSnapshot,
  retainedTargets: readonly BrowserTarget[],
): ReadonlyMap<string, ChainTargetEvaluation> {
  const evaluations = new Map<string, ChainTargetEvaluation>();
  if (retainedTargets.length === 0) return evaluations;

  if (!snapshot.tableRevisionMatches) {
    for (const chain of snapshot.chains) {
      for (const target of retainedTargets) {
        evaluations.set(JSON.stringify([chain.id, target.browser, target.version]), {
          status: 'unresolved',
          reason: 'table-revision-mismatch',
          selectedAlternative: null,
          firstUsableAlternative: null,
          laterUsableAlternatives: [],
          unknownSelectionAlternative: null,
        });
      }
    }
    return evaluations;
  }

  const selectionOps: BrowserCompoundOperation[] = [];
  const implementationOps: BrowserCompoundOperation[] = [];
  const opIds = new Map<string, { selOpId: string | null; implOpId: string }>();
  let opCounter = 0;

  for (const chain of snapshot.chains) {
    for (const alt of chain.alternatives) {
      const altKey = JSON.stringify([chain.id, alt.id]);
      const implOpId = `impl_${opCounter}`;
      implementationOps.push({ id: implOpId, requirements: alt.implementationRequirements });
      let selOpId: string | null = null;
      if (!alt.unconditional) {
        selOpId = `sel_${opCounter}`;
        selectionOps.push({ id: selOpId, requirements: alt.selectionTests });
      }
      opIds.set(altKey, { selOpId, implOpId });
      opCounter += 1;
    }
  }

  const selectionChecked = checkBrowserCompoundFeatureSupport({
    operations: selectionOps,
    targets: retainedTargets,
    ...(snapshot.table === undefined ? {} : { table: snapshot.table }),
  });
  const implementationChecked = checkBrowserCompoundFeatureSupport({
    operations: implementationOps,
    targets: retainedTargets,
    ...(snapshot.table === undefined ? {} : { table: snapshot.table }),
  });

  const selectionByOpAndTarget = new Map<
    string,
    {
      readonly status: CompoundOperationStatus;
      readonly blockingPrerequisites: readonly BrowserCompoundBlockingPrerequisite[];
    }
  >();
  for (const op of selectionChecked.operations) {
    for (const targetResult of op.targets) {
      if (!targetResult.target) continue;
      selectionByOpAndTarget.set(
        JSON.stringify([op.id, targetResult.target.browser, targetResult.target.version]),
        {
          status: targetResult.status,
          blockingPrerequisites: targetResult.blockingPrerequisites,
        },
      );
    }
  }

  const implementationByOpAndTarget = new Map<
    string,
    {
      readonly status: CompoundOperationStatus;
      readonly blockingPrerequisites: readonly BrowserCompoundBlockingPrerequisite[];
    }
  >();
  for (const op of implementationChecked.operations) {
    for (const targetResult of op.targets) {
      if (!targetResult.target) continue;
      implementationByOpAndTarget.set(
        JSON.stringify([op.id, targetResult.target.browser, targetResult.target.version]),
        {
          status: targetResult.status,
          blockingPrerequisites: targetResult.blockingPrerequisites,
        },
      );
    }
  }

  for (const chain of snapshot.chains) {
    for (const target of retainedTargets) {
      const evalKey = JSON.stringify([chain.id, target.browser, target.version]);
      if (chain.alternatives.length === 0) {
        evaluations.set(evalKey, {
          status: 'unresolved',
          reason: 'empty-alternatives',
          selectedAlternative: null,
          firstUsableAlternative: null,
          laterUsableAlternatives: [],
          unknownSelectionAlternative: null,
        });
        continue;
      }

      const evaluatedAlts: EvaluatedFallbackAlternative[] = chain.alternatives.map((alt) => {
        const ids = opIds.get(JSON.stringify([chain.id, alt.id]))!;
        const selResult =
          ids.selOpId === null
            ? undefined
            : selectionByOpAndTarget.get(
                JSON.stringify([ids.selOpId, target.browser, target.version]),
              );
        const implResult = implementationByOpAndTarget.get(
          JSON.stringify([ids.implOpId, target.browser, target.version]),
        )!;
        const selectionStatus = toSelectionStatus(alt.unconditional, selResult?.status);
        const implementationStatus = implResult.status;
        const usable = selectionStatus === 'selected' && implementationStatus === 'supported';

        return {
          id: alt.id,
          index: alt.index,
          unconditional: alt.unconditional,
          selectionTests: alt.selectionTests.map(cloneUsage),
          implementationRequirements: alt.implementationRequirements.map(cloneUsage),
          selectionStatus,
          implementationStatus,
          usable,
          selectionBlockingPrerequisites: (selResult?.blockingPrerequisites ?? []).map(
            clonePrerequisite,
          ),
          implementationBlockingPrerequisites:
            implResult.blockingPrerequisites.map(clonePrerequisite),
        };
      });

      const firstCandidateIndex = evaluatedAlts.findIndex(
        (alt) => alt.selectionStatus !== 'not-selected',
      );
      if (firstCandidateIndex === -1) {
        evaluations.set(evalKey, {
          status: 'exhausted',
          reason: null,
          selectedAlternative: null,
          firstUsableAlternative: null,
          laterUsableAlternatives: [],
          unknownSelectionAlternative: null,
        });
        continue;
      }

      const candidate = evaluatedAlts[firstCandidateIndex]!;
      const later = evaluatedAlts.slice(firstCandidateIndex + 1);
      const laterUsable = later.filter((alt) => alt.usable);

      if (candidate.selectionStatus === 'unknown') {
        evaluations.set(evalKey, {
          status: 'unresolved',
          reason: 'unknown-selection',
          selectedAlternative: null,
          firstUsableAlternative: null,
          laterUsableAlternatives: laterUsable,
          unknownSelectionAlternative: candidate,
        });
        continue;
      }

      if (candidate.implementationStatus === 'supported') {
        evaluations.set(evalKey, {
          status: 'usable',
          reason: null,
          selectedAlternative: candidate,
          firstUsableAlternative: candidate,
          laterUsableAlternatives: laterUsable,
          unknownSelectionAlternative: null,
        });
        continue;
      }

      if (candidate.implementationStatus === 'unknown') {
        evaluations.set(evalKey, {
          status: 'unresolved',
          reason: 'unresolved-implementation',
          selectedAlternative: candidate,
          firstUsableAlternative: laterUsable[0] ?? null,
          laterUsableAlternatives: laterUsable,
          unknownSelectionAlternative: null,
        });
        continue;
      }

      // Selected alternative has definitely unsupported implementation/companion requirements.
      if (laterUsable.length > 0) {
        evaluations.set(evalKey, {
          status: 'shadowed-incompatible',
          reason: null,
          selectedAlternative: candidate,
          firstUsableAlternative: laterUsable[0]!,
          laterUsableAlternatives: laterUsable,
          unknownSelectionAlternative: null,
        });
        continue;
      }

      const hasUnresolvedLater = later.some(
        (alt) =>
          alt.selectionStatus === 'unknown' ||
          (alt.selectionStatus === 'selected' && alt.implementationStatus === 'unknown'),
      );
      if (hasUnresolvedLater) {
        evaluations.set(evalKey, {
          status: 'unresolved',
          reason: 'unresolved-later-alternative',
          selectedAlternative: candidate,
          firstUsableAlternative: null,
          laterUsableAlternatives: [],
          unknownSelectionAlternative: null,
        });
        continue;
      }

      evaluations.set(evalKey, {
        status: 'incompatible-no-usable-fallback',
        reason: null,
        selectedAlternative: candidate,
        firstUsableAlternative: null,
        laterUsableAlternatives: [],
        unknownSelectionAlternative: null,
      });
    }
  }

  return evaluations;
}

function toShadowingSelector(alternative: EvaluatedFallbackAlternative): ShadowingSelector {
  return {
    alternativeId: alternative.id,
    alternativeIndex: alternative.index,
    unconditional: alternative.unconditional,
    selectionTests: alternative.selectionTests.map(cloneUsage),
  };
}

function compareComparisons(
  left: BrowserFallbackChainComparison,
  right: BrowserFallbackChainComparison,
): number {
  return compareStrings(left.chainId, right.chainId) || compareTargets(left.target, right.target);
}

/**
 * Compares the first selected and first usable implementation in each
 * caller-supplied ordered fallback chain across retained browser targets.
 * Identifies newly selected fallbacks whose required companion or
 * implementation features lack support even though a later alternative remains
 * usable, while keeping unknown selections and unresolved requirements
 * separate. Does not infer execution order, parse source, fetch support data,
 * or run browsers.
 */
export function assessBrowserTargetFallbackChainLoss(
  input: BrowserTargetFallbackChainLossInput,
): BrowserTargetFallbackChainLossResult {
  if (!isObject(input)) return invalid();

  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);

  const retainedTargets = after.targets
    .filter((target) => before.targetKeys.has(targetKey(target)))
    .map((target) => ({ browser: target.browser, version: target.version }))
    .sort(compareTargets);

  const beforeEvaluations = evaluateSnapshotChains(before, retainedTargets);
  const afterEvaluations = evaluateSnapshotChains(after, retainedTargets);

  const losses: BrowserFallbackChainLossFinding[] = [];
  const unchangedShadowed: BrowserFallbackChainComparison[] = [];
  const usable: BrowserFallbackChainComparison[] = [];
  const unusableWithoutFallback: BrowserFallbackChainComparison[] = [];
  const unresolved: BrowserFallbackChainComparison[] = [];

  for (const chain of after.chains) {
    for (const target of retainedTargets) {
      const evalKey = JSON.stringify([chain.id, target.browser, target.version]);
      const afterEval = afterEvaluations.get(evalKey)!;
      const beforeEval = beforeEvaluations.get(evalKey) ?? null;
      const targetCopy: BrowserTarget = { browser: target.browser, version: target.version };

      if (afterEval.status === 'unresolved') {
        const selected = afterEval.selectedAlternative;
        unresolved.push({
          chainId: chain.id,
          target: targetCopy,
          status: 'unresolved',
          reason: afterEval.reason,
          before: beforeEval,
          after: afterEval,
          shadowingSelector:
            selected !== null && afterEval.laterUsableAlternatives.length > 0
              ? toShadowingSelector(selected)
              : null,
          missingCompanionRequirements: selected
            ? selected.implementationBlockingPrerequisites.map(clonePrerequisite)
            : [],
          laterUsableAlternatives: afterEval.laterUsableAlternatives,
        });
        continue;
      }

      if (beforeEval === null) {
        const selected = afterEval.selectedAlternative;
        unresolved.push({
          chainId: chain.id,
          target: targetCopy,
          status: 'unresolved',
          reason: 'unmatched-before-chain',
          before: null,
          after: afterEval,
          shadowingSelector:
            afterEval.status === 'shadowed-incompatible' && selected !== null
              ? toShadowingSelector(selected)
              : null,
          missingCompanionRequirements:
            afterEval.status === 'shadowed-incompatible' && selected !== null
              ? selected.implementationBlockingPrerequisites.map(clonePrerequisite)
              : [],
          laterUsableAlternatives: afterEval.laterUsableAlternatives,
        });
        continue;
      }

      if (afterEval.status === 'usable') {
        let comparisonStatus: BrowserFallbackChainComparisonStatus;
        if (beforeEval.status === 'usable') {
          const beforeSelected = beforeEval.selectedAlternative!;
          const afterSelected = afterEval.selectedAlternative!;
          if (
            beforeSelected.id === afterSelected.id &&
            areAlternativesEquivalent(beforeSelected, afterSelected)
          ) {
            comparisonStatus = 'unchanged-usable';
          } else if (areAlternativesEquivalent(beforeSelected, afterSelected)) {
            comparisonStatus = 'equivalent-usable';
          } else {
            comparisonStatus = 'switched-usable';
          }
        } else if (beforeEval.status === 'unresolved') {
          comparisonStatus = 'usable-after-unresolved';
        } else {
          comparisonStatus = 'recovered-usable';
        }

        usable.push({
          chainId: chain.id,
          target: targetCopy,
          status: comparisonStatus,
          reason: null,
          before: beforeEval,
          after: afterEval,
          shadowingSelector: null,
          missingCompanionRequirements: [],
          laterUsableAlternatives: afterEval.laterUsableAlternatives,
        });
        continue;
      }

      if (afterEval.status === 'shadowed-incompatible') {
        const afterSelected = afterEval.selectedAlternative!;
        const shadowingSelector = toShadowingSelector(afterSelected);
        const missingCompanionRequirements =
          afterSelected.implementationBlockingPrerequisites.map(clonePrerequisite);

        if (beforeEval.status === 'unresolved') {
          unresolved.push({
            chainId: chain.id,
            target: targetCopy,
            status: 'unresolved',
            reason: 'unresolved-before',
            before: beforeEval,
            after: afterEval,
            shadowingSelector,
            missingCompanionRequirements,
            laterUsableAlternatives: afterEval.laterUsableAlternatives,
          });
          continue;
        }

        const beforeSelected = beforeEval.selectedAlternative;
        const alreadySelectedEquivalentBroken =
          (beforeEval.status === 'shadowed-incompatible' ||
            beforeEval.status === 'incompatible-no-usable-fallback') &&
          beforeSelected !== null &&
          areAlternativesEquivalent(beforeSelected, afterSelected);

        if (alreadySelectedEquivalentBroken) {
          unchangedShadowed.push({
            chainId: chain.id,
            target: targetCopy,
            status: 'unchanged-shadowed',
            reason: null,
            before: beforeEval,
            after: afterEval,
            shadowingSelector,
            missingCompanionRequirements,
            laterUsableAlternatives: afterEval.laterUsableAlternatives,
          });
          continue;
        }

        losses.push({
          chainId: chain.id,
          target: targetCopy,
          status: 'fallback-chain-loss',
          reason: null,
          before: beforeEval,
          after: afterEval,
          shadowingSelector,
          missingCompanionRequirements,
          laterUsableAlternatives: afterEval.laterUsableAlternatives,
          firstUsableAfter: afterEval.firstUsableAlternative!,
        });
        continue;
      }

      // afterEval.status === 'exhausted' || 'incompatible-no-usable-fallback'
      const afterSelected = afterEval.selectedAlternative;
      unusableWithoutFallback.push({
        chainId: chain.id,
        target: targetCopy,
        status: 'unusable-without-fallback',
        reason: null,
        before: beforeEval,
        after: afterEval,
        shadowingSelector: null,
        missingCompanionRequirements: afterSelected
          ? afterSelected.implementationBlockingPrerequisites.map(clonePrerequisite)
          : [],
        laterUsableAlternatives: [],
      });
    }
  }

  losses.sort(compareComparisons);
  unchangedShadowed.sort(compareComparisons);
  usable.sort(compareComparisons);
  unusableWithoutFallback.sort(compareComparisons);
  unresolved.sort(compareComparisons);

  return {
    provenance: {
      validatorVersion: BROWSER_TARGET_FALLBACK_CHAIN_LOSS_VERSION,
      compoundCheckVersion: BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      beforeTableRevision: before.tableRevision,
      afterTableRevision: after.tableRevision,
      beforeTableRevisionMatches: before.tableRevisionMatches,
      afterTableRevisionMatches: after.tableRevisionMatches,
      evidenceLevel: 'static_tool',
    },
    retainedTargets,
    losses,
    unchangedShadowed,
    usable,
    unusableWithoutFallback,
    unresolved,
  };
}
