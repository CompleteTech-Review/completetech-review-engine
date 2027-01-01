import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewInput,
  type NormalizedDependencyReviewDelta,
} from './dependency-review-delta.js';

/** Static offline comparison of consecutive dependency review deltas for source roundtrips. */
export const SUPPLY_MANIFEST_SOURCE_ROUNDTRIP_VERSION = '1.0.0';

const STATIC_DISCLAIMERS: readonly string[] = Object.freeze([
  'Static observation only: no registry lookups, package installation, or risk scores were produced.',
  'Tracks unambiguous removal and addition pairs for an unchanged ecosystem, package, manifest, and version across two consecutive deltas.',
  'Completeness flags are caller-supplied and not independently verified by this comparator.',
]);

export interface SupplyManifestSourceRoundtripStep {
  readonly binding: DependencyReviewBinding;
  readonly input: DependencyReviewInput;
}

export type SupplyManifestSourceRoundtripStatus =
  'restored' | 'retained' | 'switched_again' | 'inconclusive';

export type SupplyManifestSourceRoundtripReason =
  | 'exact_reversal'
  | 'no_followup_change'
  | 'followup_source_switch'
  | 'incomplete_first_delta'
  | 'incomplete_second_delta'
  | 'incomplete_both_deltas'
  | 'unexplained_intermediate_source'
  | 'partial_followup_change'
  | 'competing_version_change';

export interface SupplyManifestSourceRoundtripEntry {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly manifest: string;
  readonly version: string;
  readonly status: SupplyManifestSourceRoundtripStatus;
  readonly reason: SupplyManifestSourceRoundtripReason;
  readonly initialSource: string;
  readonly intermediateSource: string;
  readonly finalSource: string | null;
  readonly firstChanged: boolean;
  readonly secondChanged: boolean;
}

export interface SupplyManifestSourceRoundtripSummary {
  readonly entryCount: number;
  readonly restoredCount: number;
  readonly retainedCount: number;
  readonly switchedAgainCount: number;
  readonly inconclusiveCount: number;
}

export interface SupplyManifestSourceRoundtripReport {
  readonly analyzerVersion: typeof SUPPLY_MANIFEST_SOURCE_ROUNDTRIP_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly repository: string;
  readonly firstBinding: DependencyReviewBinding;
  readonly secondBinding: DependencyReviewBinding;
  readonly firstComplete: boolean;
  readonly secondComplete: boolean;
  readonly completeness: 'complete' | 'incomplete';
  readonly status: 'complete' | 'inconclusive';
  readonly restored: readonly SupplyManifestSourceRoundtripEntry[];
  readonly retained: readonly SupplyManifestSourceRoundtripEntry[];
  readonly switchedAgain: readonly SupplyManifestSourceRoundtripEntry[];
  readonly inconclusive: readonly SupplyManifestSourceRoundtripEntry[];
  readonly entries: readonly SupplyManifestSourceRoundtripEntry[];
  readonly summary: SupplyManifestSourceRoundtripSummary;
  readonly disclaimers: readonly string[];
}

export class SupplyManifestSourceRoundtripError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupplyManifestSourceRoundtripError';
  }
}

type NormalizedChange = NormalizedDependencyReviewDelta['changes'][number];

interface SlotChanges {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly manifest: string;
  removed?: NormalizedChange;
  added?: NormalizedChange;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function slotKey(ecosystem: string, packageName: string, manifest: string): string {
  return JSON.stringify([ecosystem, packageName, manifest]);
}

function indexBySlot(delta: NormalizedDependencyReviewDelta): Map<string, SlotChanges> {
  const bySlot = new Map<string, SlotChanges>();
  for (const change of delta.changes) {
    const key = slotKey(change.ecosystem, change.packageName, change.manifest);
    let slot = bySlot.get(key);
    if (!slot) {
      slot = {
        ecosystem: change.ecosystem,
        packageName: change.packageName,
        manifest: change.manifest,
      };
      bySlot.set(key, slot);
    }
    if (change.action === 'removed') {
      slot.removed = change;
    } else {
      slot.added = change;
    }
  }
  return bySlot;
}

function incompleteReason(
  firstComplete: boolean,
  secondComplete: boolean,
): SupplyManifestSourceRoundtripReason | null {
  if (!firstComplete && !secondComplete) return 'incomplete_both_deltas';
  if (!firstComplete) return 'incomplete_first_delta';
  if (!secondComplete) return 'incomplete_second_delta';
  return null;
}

function validateStep(
  label: 'first' | 'second',
  step: SupplyManifestSourceRoundtripStep,
): NormalizedDependencyReviewDelta {
  if (!step || typeof step !== 'object' || Array.isArray(step)) {
    throw new SupplyManifestSourceRoundtripError(`invalid ${label} dependency review step`);
  }
  return normalizeDependencyReviewDelta(step.binding, step.input);
}

function compareEntries(
  left: SupplyManifestSourceRoundtripEntry,
  right: SupplyManifestSourceRoundtripEntry,
): number {
  const leftFields = [
    left.ecosystem,
    left.packageName,
    left.manifest,
    left.version,
    left.initialSource,
    left.intermediateSource,
    left.finalSource ?? '',
  ];
  const rightFields = [
    right.ecosystem,
    right.packageName,
    right.manifest,
    right.version,
    right.initialSource,
    right.intermediateSource,
    right.finalSource ?? '',
  ];
  for (let index = 0; index < leftFields.length; index += 1) {
    const comparison = compareStrings(leftFields[index]!, rightFields[index]!);
    if (comparison !== 0) return comparison;
  }
  return 0;
}

function makeEntry(
  slot: SlotChanges,
  version: string,
  status: SupplyManifestSourceRoundtripStatus,
  reason: SupplyManifestSourceRoundtripReason,
  initialSource: string,
  intermediateSource: string,
  finalSource: string | null,
  secondChanged: boolean,
): SupplyManifestSourceRoundtripEntry {
  return Object.freeze({
    ecosystem: slot.ecosystem,
    packageName: slot.packageName,
    manifest: slot.manifest,
    version,
    status,
    reason,
    initialSource,
    intermediateSource,
    finalSource,
    firstChanged: true,
    secondChanged,
  });
}

/**
 * Compare two consecutive dependency review deltas to observe which source switches
 * for an unchanged ecosystem, package, manifest, and version survived a follow-up push.
 */
export function compareSupplyManifestSourceRoundtrips(
  first: SupplyManifestSourceRoundtripStep,
  second: SupplyManifestSourceRoundtripStep,
): SupplyManifestSourceRoundtripReport {
  const firstDelta = validateStep('first', first);
  const secondDelta = validateStep('second', second);

  if (firstDelta.binding.repository !== secondDelta.binding.repository) {
    throw new SupplyManifestSourceRoundtripError(
      'repository mismatch between consecutive dependency review deltas',
    );
  }
  if (firstDelta.binding.headSha !== secondDelta.binding.baseSha) {
    throw new SupplyManifestSourceRoundtripError(
      'consecutive chain mismatch: first headSha must equal second baseSha',
    );
  }

  const firstSlots = indexBySlot(firstDelta);
  const secondSlots = indexBySlot(secondDelta);
  const incomplete = incompleteReason(firstDelta.complete, secondDelta.complete);
  const entries: SupplyManifestSourceRoundtripEntry[] = [];

  for (const [key, firstSlot] of firstSlots.entries()) {
    const { removed: firstRemoved, added: firstAdded } = firstSlot;
    if (!firstRemoved || !firstAdded) continue;
    if (firstRemoved.version !== firstAdded.version) continue;
    if (firstRemoved.source === firstAdded.source) continue;

    const version = firstRemoved.version;
    const initialSource = firstRemoved.source;
    const intermediateSource = firstAdded.source;
    const secondSlot = secondSlots.get(key);

    if (!secondSlot) {
      if (incomplete) {
        entries.push(
          makeEntry(
            firstSlot,
            version,
            'inconclusive',
            incomplete,
            initialSource,
            intermediateSource,
            null,
            false,
          ),
        );
      } else {
        entries.push(
          makeEntry(
            firstSlot,
            version,
            'retained',
            'no_followup_change',
            initialSource,
            intermediateSource,
            intermediateSource,
            false,
          ),
        );
      }
      continue;
    }

    const { removed: secondRemoved, added: secondAdded } = secondSlot;
    if (
      (secondRemoved && secondRemoved.version !== version) ||
      (secondAdded && secondAdded.version !== version)
    ) {
      entries.push(
        makeEntry(
          firstSlot,
          version,
          'inconclusive',
          'competing_version_change',
          initialSource,
          intermediateSource,
          secondAdded ? secondAdded.source : null,
          true,
        ),
      );
      continue;
    }

    if (secondRemoved && secondAdded) {
      if (secondRemoved.source !== intermediateSource) {
        entries.push(
          makeEntry(
            firstSlot,
            version,
            'inconclusive',
            'unexplained_intermediate_source',
            initialSource,
            intermediateSource,
            secondAdded.source,
            true,
          ),
        );
      } else if (incomplete) {
        entries.push(
          makeEntry(
            firstSlot,
            version,
            'inconclusive',
            incomplete,
            initialSource,
            intermediateSource,
            secondAdded.source,
            true,
          ),
        );
      } else if (secondAdded.source === initialSource) {
        entries.push(
          makeEntry(
            firstSlot,
            version,
            'restored',
            'exact_reversal',
            initialSource,
            intermediateSource,
            initialSource,
            true,
          ),
        );
      } else if (secondAdded.source !== intermediateSource) {
        entries.push(
          makeEntry(
            firstSlot,
            version,
            'switched_again',
            'followup_source_switch',
            initialSource,
            intermediateSource,
            secondAdded.source,
            true,
          ),
        );
      } else {
        entries.push(
          makeEntry(
            firstSlot,
            version,
            'retained',
            'no_followup_change',
            initialSource,
            intermediateSource,
            intermediateSource,
            false,
          ),
        );
      }
      continue;
    }

    if (secondRemoved && secondRemoved.source !== intermediateSource) {
      entries.push(
        makeEntry(
          firstSlot,
          version,
          'inconclusive',
          'unexplained_intermediate_source',
          initialSource,
          intermediateSource,
          null,
          true,
        ),
      );
    } else {
      entries.push(
        makeEntry(
          firstSlot,
          version,
          'inconclusive',
          'partial_followup_change',
          initialSource,
          intermediateSource,
          secondAdded ? secondAdded.source : null,
          true,
        ),
      );
    }
  }

  entries.sort(compareEntries);
  const restored = Object.freeze(entries.filter((entry) => entry.status === 'restored'));
  const retained = Object.freeze(entries.filter((entry) => entry.status === 'retained'));
  const switchedAgain = Object.freeze(entries.filter((entry) => entry.status === 'switched_again'));
  const inconclusive = Object.freeze(entries.filter((entry) => entry.status === 'inconclusive'));

  const allComplete = firstDelta.complete && secondDelta.complete;
  return Object.freeze({
    analyzerVersion: SUPPLY_MANIFEST_SOURCE_ROUNDTRIP_VERSION,
    evidenceLevel: 'static_tool',
    repository: firstDelta.binding.repository,
    firstBinding: firstDelta.binding,
    secondBinding: secondDelta.binding,
    firstComplete: firstDelta.complete,
    secondComplete: secondDelta.complete,
    completeness: allComplete ? 'complete' : 'incomplete',
    status: allComplete && inconclusive.length === 0 ? 'complete' : 'inconclusive',
    restored,
    retained,
    switchedAgain,
    inconclusive,
    entries: Object.freeze(entries),
    summary: Object.freeze({
      entryCount: entries.length,
      restoredCount: restored.length,
      retainedCount: retained.length,
      switchedAgainCount: switchedAgain.length,
      inconclusiveCount: inconclusive.length,
    }),
    disclaimers: STATIC_DISCLAIMERS,
  });
}
