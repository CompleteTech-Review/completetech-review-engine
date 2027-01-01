import { CapturedFeedbackSignalSchema, type CapturedFeedbackSignal } from '@ctr/core';
import {
  FeedbackPrecisionError,
  scoreFeedbackPrecision,
  type AgentFeedbackPrecision,
  type FeedbackFinding,
} from './feedback-precision.js';
import {
  scoreFeedbackPrecisionPublicationCohorts,
  type FeedbackFindingPublication,
  type FeedbackRunPublication,
} from './feedback-publication-cohorts.js';
import {
  FeedbackVerdictTransitionError,
  reportFeedbackVerdictTransitions,
  type FeedbackVerdict,
  type FeedbackVerdictTotals,
  type FeedbackVerdictTransitionGroup,
} from './feedback-verdict-transitions.js';

export interface FeedbackFirstAppearanceGroup {
  readonly verdict: FeedbackVerdict;
  readonly findingIds: readonly string[];
}

export interface AgentPublishedFeedbackTransitions {
  readonly agentId: string;
  readonly previous: FeedbackVerdictTotals;
  readonly current: FeedbackVerdictTotals;
  readonly transitions: readonly FeedbackVerdictTransitionGroup[];
  readonly firstAppearances: readonly FeedbackFirstAppearanceGroup[];
}

export interface PublishedFeedbackTransitionsReport {
  readonly previousAsOf: string;
  readonly currentAsOf: string;
  readonly agents: readonly AgentPublishedFeedbackTransitions[];
}

interface Instant {
  readonly seconds: number;
  readonly fraction: string;
}

const LIMIT = 100_000;
const RFC3339 = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

const ZERO_TOTALS: FeedbackVerdictTotals = Object.freeze({
  findings: 0,
  accepted: 0,
  rejected: 0,
  undetermined: 0,
  precision: null,
});

function parseInstant(value: string): Instant {
  const match = RFC3339.exec(value);
  const seconds = match === null ? Number.NaN : Date.parse(`${match[1]}${match[3]}`);
  if (!Number.isFinite(seconds)) throw new FeedbackPrecisionError('occurred_at');
  return { seconds, fraction: (match![2] ?? '').replace(/0+$/, '') };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareInstants(a: Instant, b: Instant): number {
  return a.seconds - b.seconds || compareText(a.fraction, b.fraction);
}

function canonicalInstant(at: Instant): string {
  const whole = new Date(at.seconds).toISOString().replace(/\.\d{3}Z$/, '');
  return `${whole}${at.fraction ? `.${at.fraction}` : ''}Z`;
}

function verdictOf(score: AgentFeedbackPrecision): FeedbackVerdict {
  if (score.accepted === 1) return 'accepted';
  if (score.rejected === 1) return 'rejected';
  return 'undetermined';
}

function toTotals(score: AgentFeedbackPrecision): FeedbackVerdictTotals {
  return Object.freeze({
    findings: score.findings,
    accepted: score.accepted,
    rejected: score.rejected,
    undetermined: score.undetermined,
    precision: score.precision,
  });
}

/**
 * Offline account separating newly published findings from verdict changes on
 * findings that were already eligible at both RFC 3339 observation boundaries.
 *
 * Composes `scoreFeedbackPrecisionPublicationCohorts` for cohort validation and
 * both endpoint snapshots with `reportFeedbackVerdictTransitions` for findings
 * eligible at both instants, plus a separate per-agent breakdown of first
 * appearances grouped by current verdict. Reasons and actor data are omitted.
 *
 * Internal to `@ctr/evaluation`: does not choose feedback polarity, connect live
 * sources, select alert thresholds, or persist feedback.
 */
export function reportPublishedFeedbackTransitions(
  findings: readonly FeedbackFinding[],
  signalInputs: readonly unknown[],
  runPublicationInputs: readonly FeedbackRunPublication[],
  findingPublicationInputs: readonly FeedbackFindingPublication[],
  boundaries: readonly [string, string],
): PublishedFeedbackTransitionsReport {
  if (
    !Array.isArray(findings) ||
    !Array.isArray(signalInputs) ||
    !Array.isArray(runPublicationInputs) ||
    !Array.isArray(findingPublicationInputs)
  ) {
    throw new FeedbackVerdictTransitionError('request');
  }
  if (!Array.isArray(boundaries) || boundaries.length !== 2) {
    throw new FeedbackVerdictTransitionError('boundaries');
  }
  if (
    findings.length > LIMIT ||
    signalInputs.length > LIMIT ||
    runPublicationInputs.length > LIMIT ||
    findingPublicationInputs.length > LIMIT
  ) {
    throw new FeedbackPrecisionError('too_many');
  }

  // Snapshot only attribution fields so provenance never splits agent groups and
  // getters cannot mutate validated inputs between cohort and transition scoring.
  const cleanFindings: FeedbackFinding[] = findings.map((input) => {
    if (input === null || typeof input !== 'object') {
      throw new FeedbackPrecisionError('finding');
    }
    return {
      findingId: input.findingId,
      reviewRunId: input.reviewRunId,
      agentId: input.agentId,
    };
  });
  const cleanSignals: CapturedFeedbackSignal[] = signalInputs.map((input) => {
    const parsed = CapturedFeedbackSignalSchema.safeParse(input);
    if (!parsed.success) throw new FeedbackPrecisionError('signal');
    return parsed.data;
  });
  const cleanRunPublications: FeedbackRunPublication[] = runPublicationInputs.map((input) => {
    if (input === null || typeof input !== 'object') {
      throw new FeedbackPrecisionError('run_publication');
    }
    return {
      reviewRunId: input.reviewRunId,
      publishedAt: input.publishedAt,
    };
  });
  const cleanFindingPublications: FeedbackFindingPublication[] = findingPublicationInputs.map(
    (input) => {
      if (input === null || typeof input !== 'object') {
        throw new FeedbackPrecisionError('finding_publication');
      }
      return {
        findingId: input.findingId,
        publishedAt: input.publishedAt,
      };
    },
  );

  // Delegate full input validation and both authoritative cohort endpoint snapshots.
  const cohortSeries = scoreFeedbackPrecisionPublicationCohorts(
    cleanFindings,
    cleanSignals,
    [],
    cleanRunPublications,
    cleanFindingPublications,
    boundaries,
  );
  const [firstAt, secondAt] = boundaries.map(parseInstant).sort(compareInstants) as [
    Instant,
    Instant,
  ];
  const previousAsOf = canonicalInstant(firstAt);
  const currentAsOf = canonicalInstant(secondAt);

  if (cohortSeries.length === 0) {
    return Object.freeze({
      previousAsOf,
      currentAsOf,
      agents: Object.freeze([]),
    });
  }

  const runPublishedAt = new Map<string, Instant>();
  for (const publication of cleanRunPublications) {
    runPublishedAt.set(publication.reviewRunId, parseInstant(publication.publishedAt));
  }
  const findingPublishedAt = new Map<string, Instant>();
  for (const publication of cleanFindingPublications) {
    findingPublishedAt.set(publication.findingId, parseInstant(publication.publishedAt));
  }

  const bothFindings: FeedbackFinding[] = [];
  const bothIds = new Set<string>();
  const newFindings: FeedbackFinding[] = [];
  const newIds = new Set<string>();

  for (const finding of cleanFindings) {
    const runAt = runPublishedAt.get(finding.reviewRunId)!;
    const findAt = findingPublishedAt.get(finding.findingId)!;
    const eligibleAtSecond =
      compareInstants(runAt, secondAt) <= 0 && compareInstants(findAt, secondAt) <= 0;
    if (!eligibleAtSecond) continue;
    const eligibleAtFirst =
      compareInstants(runAt, firstAt) <= 0 && compareInstants(findAt, firstAt) <= 0;
    if (eligibleAtFirst) {
      bothFindings.push(finding);
      bothIds.add(finding.findingId);
    } else {
      newFindings.push(finding);
      newIds.add(finding.findingId);
    }
  }

  const bothSignals: CapturedFeedbackSignal[] = [];
  const newSignalsByFinding = new Map<string, CapturedFeedbackSignal[]>();
  for (const signal of cleanSignals) {
    if (bothIds.has(signal.findingId)) {
      bothSignals.push(signal);
    } else if (newIds.has(signal.findingId)) {
      if (compareInstants(parseInstant(signal.occurredAt), secondAt) <= 0) {
        let list = newSignalsByFinding.get(signal.findingId);
        if (list === undefined) {
          list = [];
          newSignalsByFinding.set(signal.findingId, list);
        }
        list.push(signal);
      }
    }
  }

  const transitionReport = reportFeedbackVerdictTransitions(bothFindings, bothSignals, boundaries);
  const transitionsByAgent = new Map<string, readonly FeedbackVerdictTransitionGroup[]>();
  for (const agent of transitionReport.agents) {
    transitionsByAgent.set(agent.agentId, agent.transitions);
  }

  const appearancesByAgent = new Map<string, Map<FeedbackVerdict, string[]>>();
  for (const finding of newFindings) {
    const verdict = verdictOf(
      scoreFeedbackPrecision([finding], newSignalsByFinding.get(finding.findingId) ?? [])[0]!,
    );
    let buckets = appearancesByAgent.get(finding.agentId);
    if (buckets === undefined) {
      buckets = new Map();
      appearancesByAgent.set(finding.agentId, buckets);
    }
    let ids = buckets.get(verdict);
    if (ids === undefined) {
      ids = [];
      buckets.set(verdict, ids);
    }
    ids.push(finding.findingId);
  }

  const previousByAgent = new Map<string, FeedbackVerdictTotals>();
  const currentByAgent = new Map<string, FeedbackVerdictTotals>();
  for (const row of cohortSeries) {
    if (row.asOf === previousAsOf) {
      previousByAgent.set(row.agentId, toTotals(row));
    } else if (row.asOf === currentAsOf) {
      currentByAgent.set(row.agentId, toTotals(row));
    }
  }

  const agentIds = [...currentByAgent.keys()].sort(compareText);
  const agents: AgentPublishedFeedbackTransitions[] = agentIds.map((agentId) => {
    const appearanceBuckets = appearancesByAgent.get(agentId);
    const firstAppearances: FeedbackFirstAppearanceGroup[] =
      appearanceBuckets === undefined
        ? []
        : [...appearanceBuckets.entries()]
            .sort(([a], [b]) => compareText(a, b))
            .map(([verdict, ids]) =>
              Object.freeze({
                verdict,
                findingIds: Object.freeze([...ids].sort(compareText)),
              }),
            );

    return Object.freeze({
      agentId,
      previous: previousByAgent.get(agentId) ?? ZERO_TOTALS,
      current: currentByAgent.get(agentId)!,
      transitions: transitionsByAgent.get(agentId) ?? Object.freeze([]),
      firstAppearances: Object.freeze(firstAppearances),
    });
  });

  return Object.freeze({
    previousAsOf,
    currentAsOf,
    agents: Object.freeze(agents),
  });
}
