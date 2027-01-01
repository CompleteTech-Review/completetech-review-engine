import {
  validateProbeRequirementBatch,
  type ProbeRequirementBatchInput,
  type ProbeRequirementBatchResult,
} from './probe-requirement-batch.js';
import type { ProbeRequirementTarget } from './probe-requirements.js';

export interface ProbeContextShortfallBand {
  /** Requested context size for this distinct threshold. */
  readonly requestedContextTokens: number;
  /** All aliases that request this threshold on this exact target. */
  readonly aliases: readonly string[];
  /** Aliases whose observed context capacity meets this threshold. */
  readonly verifiedAliases: readonly string[];
  /** Aliases with no unambiguous context observation. */
  readonly missingAliases: readonly string[];
  /** Aliases with an observation below this threshold. */
  readonly insufficientAliases: readonly string[];
}

export interface ProbeContextShortfallTarget {
  readonly target: ProbeRequirementTarget;
  readonly bands: readonly ProbeContextShortfallBand[];
}

export interface ProbeContextOutstandingCheck {
  readonly alias: string;
  readonly capability: 'structuredOutput' | 'toolCalls';
  readonly status: 'missing' | 'insufficient';
}

export interface ProbeContextShortfallBands {
  /** Authoritative result from validateProbeRequirementBatch. */
  readonly satisfied: boolean;
  readonly validation: ProbeRequirementBatchResult;
  readonly targets: readonly ProbeContextShortfallTarget[];
  /** Unresolved non-context checks remain visible alongside context bands. */
  readonly outstandingChecks: readonly ProbeContextOutstandingCheck[];
}

interface MutableBand {
  aliases: string[];
  verifiedAliases: string[];
  missingAliases: string[];
  insufficientAliases: string[];
}

function targetKey(target: ProbeRequirementTarget): string {
  return JSON.stringify([
    target.modelId,
    target.modelVersion,
    target.connectionId,
    target.connectionVersion,
  ]);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareTargets(left: ProbeRequirementTarget, right: ProbeRequirementTarget): number {
  return (
    compareStrings(left.modelId, right.modelId) ||
    left.modelVersion - right.modelVersion ||
    compareStrings(left.connectionId, right.connectionId) ||
    left.connectionVersion - right.connectionVersion
  );
}

/**
 * Summarize context requirements at each distinct requested token threshold.
 * This is a read-only diagnostic; `satisfied` and `validation` remain the
 * authoritative complete-batch result.
 */
export function buildProbeContextShortfallBands(
  input: ProbeRequirementBatchInput,
): ProbeContextShortfallBands {
  const validation = validateProbeRequirementBatch(input);
  const requestedByAlias = new Map(
    input.requirements.flatMap((requirement) =>
      requirement.requiredProbeCapabilities.includes('context') &&
      requirement.requiredContextTokens !== undefined
        ? [[requirement.alias, requirement.requiredContextTokens] as const]
        : [],
    ),
  );
  const byTarget = new Map<
    string,
    { target: ProbeRequirementTarget; bands: Map<number, MutableBand> }
  >();
  const outstandingChecks: ProbeContextOutstandingCheck[] = [];

  for (const route of validation.routes) {
    const thresholds = byTarget.get(targetKey(route.target)) ?? {
      target: route.target,
      bands: new Map<number, MutableBand>(),
    };
    for (const check of route.checks) {
      if (check.capability === 'context') {
        const requestedContextTokens = requestedByAlias.get(route.alias);
        if (requestedContextTokens === undefined) continue;
        const band = thresholds.bands.get(requestedContextTokens) ?? {
          aliases: [],
          verifiedAliases: [],
          missingAliases: [],
          insufficientAliases: [],
        };
        band.aliases.push(route.alias);
        if (check.status === 'verified') band.verifiedAliases.push(route.alias);
        else if (check.status === 'missing') band.missingAliases.push(route.alias);
        else band.insufficientAliases.push(route.alias);
        thresholds.bands.set(requestedContextTokens, band);
      } else if (check.status !== 'verified') {
        outstandingChecks.push({
          alias: route.alias,
          capability: check.capability,
          status: check.status,
        });
      }
    }
    if (thresholds.bands.size > 0) byTarget.set(targetKey(route.target), thresholds);
  }

  const targets = [...byTarget.values()]
    .sort((left, right) => compareTargets(left.target, right.target))
    .map(({ target, bands }) =>
      Object.freeze({
        target: Object.freeze({ ...target }),
        bands: Object.freeze(
          [...bands.entries()]
            .sort(([left], [right]) => left - right)
            .map(([requestedContextTokens, band]) =>
              Object.freeze({
                requestedContextTokens,
                aliases: Object.freeze(band.aliases.sort(compareStrings)),
                verifiedAliases: Object.freeze(band.verifiedAliases.sort(compareStrings)),
                missingAliases: Object.freeze(band.missingAliases.sort(compareStrings)),
                insufficientAliases: Object.freeze(band.insufficientAliases.sort(compareStrings)),
              }),
            ),
        ),
      }),
    );
  outstandingChecks.sort(
    (left, right) =>
      compareStrings(left.alias, right.alias) ||
      compareStrings(left.capability, right.capability) ||
      compareStrings(left.status, right.status),
  );

  return Object.freeze({
    satisfied: validation.satisfied,
    validation,
    targets: Object.freeze(targets),
    outstandingChecks: Object.freeze(outstandingChecks.map((check) => Object.freeze(check))),
  });
}
