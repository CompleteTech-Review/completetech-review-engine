import { detectFeedbackAcceptanceDrops, type FeedbackAlertRequest } from './feedback-alerts.js';
import { scoreFeedbackPrecision, type FeedbackFinding } from './feedback-precision.js';

export type FeedbackVerdict = 'accepted' | 'rejected' | 'undetermined';

export interface AcceptanceDropTransition {
  readonly from: FeedbackVerdict;
  readonly to: FeedbackVerdict;
  readonly count: number;
  readonly findingIds: readonly string[];
}

export interface AcceptanceDropBreakdown {
  readonly agentId: string;
  readonly preset: string;
  readonly provider: string;
  readonly modelRevision: string;
  readonly transitions: readonly AcceptanceDropTransition[];
  readonly firstDecisions: {
    readonly accepted: number;
    readonly rejected: number;
    readonly findingIds: readonly string[];
  };
  readonly reversals: {
    readonly acceptedToRejected: number;
    readonly rejectedToAccepted: number;
    readonly acceptedToRejectedFindingIds: readonly string[];
    readonly rejectedToAcceptedFindingIds: readonly string[];
  };
}

export interface AcceptanceDropAttributionResult {
  readonly tenantId: string;
  readonly previousAsOf: string;
  readonly currentAsOf: string;
  readonly breakdowns: readonly AcceptanceDropBreakdown[];
}

const VERDICTS: readonly FeedbackVerdict[] = ['accepted', 'rejected', 'undetermined'];
const RFC3339 = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

function instant(value: string): { seconds: number; fraction: string } {
  const match = RFC3339.exec(value);
  const seconds = match === null ? Number.NaN : Date.parse(`${match[1]}${match[3]}`);
  if (!Number.isFinite(seconds)) throw new Error('Invalid feedback observation time');
  return { seconds, fraction: (match?.[2] ?? '').replace(/0+$/, '') };
}

function compareInstant(a: ReturnType<typeof instant>, b: ReturnType<typeof instant>): number {
  return a.seconds - b.seconds || (a.fraction < b.fraction ? -1 : a.fraction > b.fraction ? 1 : 0);
}

function key(
  agentId: string,
  preset: string | null,
  provider: string | null,
  model: string | null,
  revision: string | null,
): string {
  return JSON.stringify([agentId, preset, provider, model, revision]);
}

function verdict(finding: FeedbackFinding, signals: readonly unknown[]): FeedbackVerdict {
  const score = scoreFeedbackPrecision([finding], signals)[0]!;
  if (score.accepted === 1) return 'accepted';
  if (score.rejected === 1) return 'rejected';
  return 'undetermined';
}

/** Attribute an existing acceptance drop to state transitions using the same scored cohort. */
export function attributeFeedbackAcceptanceDrops(
  request: FeedbackAlertRequest,
): AcceptanceDropAttributionResult {
  const detected = detectFeedbackAcceptanceDrops(request);
  const orderedBoundaries = request.boundaries.map(instant).sort(compareInstant);
  const previousAt = orderedBoundaries[0]!;
  const currentAt = orderedBoundaries[1]!;
  const runPresets = new Map(request.runs.map((run) => [run.reviewRunId, run.preset ?? null]));
  const signalsByFinding = new Map<string, { input: unknown; at: ReturnType<typeof instant> }[]>();
  for (const input of request.signals) {
    const signal = input as { findingId: string; occurredAt: string };
    const entry = { input, at: instant(signal.occurredAt) };
    const list = signalsByFinding.get(signal.findingId) ?? [];
    list.push(entry);
    signalsByFinding.set(signal.findingId, list);
  }

  const breakdowns: AcceptanceDropBreakdown[] = [];
  for (const candidate of detected.candidates) {
    const candidateKey = key(
      candidate.current.agentId,
      candidate.current.preset,
      candidate.current.provider,
      candidate.current.model,
      candidate.current.modelRevision,
    );
    const rows = new Map<string, string[]>();
    for (const from of VERDICTS) for (const to of VERDICTS) rows.set(`${from}:${to}`, []);
    for (const input of request.findings) {
      const preset = runPresets.get(input.reviewRunId) ?? null;
      const provenance = input.modelProvenance;
      if (
        key(
          input.agentId,
          preset,
          provenance?.provider ?? null,
          provenance?.model ?? null,
          provenance?.modelRevision ?? null,
        ) !== candidateKey
      )
        continue;
      const finding: FeedbackFinding = {
        findingId: input.findingId,
        reviewRunId: input.reviewRunId,
        agentId: input.agentId,
      };
      const ownSignals = signalsByFinding.get(input.findingId) ?? [];
      const before = verdict(
        finding,
        ownSignals
          .filter((signal) => compareInstant(signal.at, previousAt) <= 0)
          .map((signal) => signal.input),
      );
      const after = verdict(
        finding,
        ownSignals
          .filter((signal) => compareInstant(signal.at, currentAt) <= 0)
          .map((signal) => signal.input),
      );
      rows.get(`${before}:${after}`)!.push(input.findingId);
    }

    const totals = (state: FeedbackVerdict) =>
      VERDICTS.reduce((sum, from) => sum + rows.get(`${from}:${state}`)!.length, 0);
    const reconciles =
      VERDICTS.every(
        (state) =>
          VERDICTS.reduce((sum, to) => sum + rows.get(`${state}:${to}`)!.length, 0) ===
          candidate.previous[
            state === 'accepted' ? 'accepted' : state === 'rejected' ? 'rejected' : 'undetermined'
          ],
      ) && VERDICTS.every((state) => totals(state) === candidate.current[state]);
    if (!reconciles) continue;

    const ids = (from: FeedbackVerdict, to: FeedbackVerdict) =>
      [...rows.get(`${from}:${to}`)!].sort();
    const transitions = VERDICTS.flatMap((from) =>
      VERDICTS.map((to) => ({ from, to, findingIds: ids(from, to) }))
        .filter((entry) => entry.findingIds.length > 0)
        .map((entry) =>
          Object.freeze({
            ...entry,
            count: entry.findingIds.length,
            findingIds: Object.freeze(entry.findingIds),
          }),
        ),
    );
    const firstAccepted = ids('undetermined', 'accepted');
    const firstRejected = ids('undetermined', 'rejected');
    const acceptedToRejected = ids('accepted', 'rejected');
    const rejectedToAccepted = ids('rejected', 'accepted');
    breakdowns.push(
      Object.freeze({
        agentId: candidate.current.agentId,
        preset: candidate.current.preset!,
        provider: candidate.current.provider!,
        modelRevision: candidate.current.modelRevision!,
        transitions: Object.freeze(transitions),
        firstDecisions: Object.freeze({
          accepted: firstAccepted.length,
          rejected: firstRejected.length,
          findingIds: Object.freeze([...firstAccepted, ...firstRejected].sort()),
        }),
        reversals: Object.freeze({
          acceptedToRejected: acceptedToRejected.length,
          rejectedToAccepted: rejectedToAccepted.length,
          acceptedToRejectedFindingIds: Object.freeze(acceptedToRejected),
          rejectedToAcceptedFindingIds: Object.freeze(rejectedToAccepted),
        }),
      }),
    );
  }
  return Object.freeze({
    tenantId: detected.tenantId,
    previousAsOf: detected.previousAsOf,
    currentAsOf: detected.currentAsOf,
    breakdowns: Object.freeze(breakdowns),
  });
}
