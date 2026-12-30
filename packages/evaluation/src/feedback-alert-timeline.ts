import {
  detectFeedbackAcceptanceDrops,
  type FeedbackAlertFinding,
  type FeedbackAlertRun,
} from './feedback-alerts.js';
import type { AcceptanceDropCandidate, AcceptanceDropOptions } from './acceptance-drop.js';

const MAX_BOUNDARIES = 100;
const MAX_REPLAY_WORK = 1_000_000;

export interface FeedbackAlertTimelineRequest {
  readonly tenantId: string;
  readonly findings: readonly FeedbackAlertFinding[];
  readonly signals: readonly unknown[];
  readonly runs: readonly FeedbackAlertRun[];
  /** Three or more RFC 3339 instants, in any order. */
  readonly boundaries: readonly string[];
  readonly options: AcceptanceDropOptions;
}

export interface FeedbackAlertTimelineInterval {
  readonly previousAsOf: string;
  readonly currentAsOf: string;
  readonly candidates: readonly AcceptanceDropCandidate[];
}

export interface FeedbackAlertTimelineResult {
  readonly tenantId: string;
  readonly boundaries: readonly string[];
  readonly intervals: readonly FeedbackAlertTimelineInterval[];
}

interface Instant {
  readonly seconds: number;
  readonly fraction: string;
}

const RFC3339 = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/;

function parseInstant(value: string): Instant {
  const match = RFC3339.exec(value);
  if (match === null) throw new Error('Invalid observation boundary');
  const seconds = Date.parse(`${match[1]}${match[3]}`);
  if (!Number.isFinite(seconds)) throw new Error('Invalid observation boundary');
  const date = new Date(seconds);
  if (Number.isNaN(date.getTime())) throw new Error('Invalid observation boundary');
  return { seconds, fraction: (match[2] ?? '').replace(/0+$/, '') };
}

function compare(a: Instant, b: Instant): number {
  if (a.seconds !== b.seconds) return a.seconds - b.seconds;
  const length = Math.max(a.fraction.length, b.fraction.length);
  return a.fraction.padEnd(length, '0') < b.fraction.padEnd(length, '0')
    ? -1
    : a.fraction.padEnd(length, '0') > b.fraction.padEnd(length, '0')
      ? 1
      : 0;
}

function canonical(at: Instant): string {
  const whole = new Date(at.seconds).toISOString().replace(/\.\d{3}Z$/, '');
  return `${whole}${at.fraction ? `.${at.fraction}` : ''}Z`;
}

/** Replay adjacent timeline observations over one authorized tenant snapshot. */
export function detectFeedbackAcceptanceDropTimeline(
  request: FeedbackAlertTimelineRequest,
): FeedbackAlertTimelineResult {
  if (request === null || typeof request !== 'object' || !Array.isArray(request.boundaries)) {
    throw new Error('Invalid timeline request');
  }
  const { boundaries, findings, signals, runs } = request;
  if (boundaries.length < 3 || boundaries.length > MAX_BOUNDARIES) {
    throw new Error('Invalid timeline boundary count');
  }
  if (!Array.isArray(findings) || !Array.isArray(signals) || !Array.isArray(runs)) {
    throw new Error('Invalid timeline snapshot');
  }
  const replayWork = (findings.length + signals.length + runs.length) * (boundaries.length - 1) * 2;
  if (!Number.isSafeInteger(replayWork) || replayWork > MAX_REPLAY_WORK) {
    throw new Error('Timeline replay limit exceeded');
  }

  const ordered = boundaries
    .map((value) => ({ at: parseInstant(value), original: value }))
    .sort((a, b) => compare(a.at, b.at));
  for (let index = 1; index < ordered.length; index++) {
    if (compare(ordered[index - 1]!.at, ordered[index]!.at) === 0) {
      throw new Error('Observation boundaries must be distinct instants');
    }
  }

  const intervals: FeedbackAlertTimelineInterval[] = [];
  for (let index = 1; index < ordered.length; index++) {
    const result = detectFeedbackAcceptanceDrops({
      tenantId: request.tenantId,
      findings,
      signals,
      runs,
      boundaries: [ordered[index - 1]!.original, ordered[index]!.original],
      options: request.options,
    });
    intervals.push(
      Object.freeze({
        previousAsOf: result.previousAsOf,
        currentAsOf: result.currentAsOf,
        candidates: result.candidates,
      }),
    );
  }

  return Object.freeze({
    tenantId: request.tenantId,
    boundaries: Object.freeze(ordered.map(({ at }) => canonical(at))),
    intervals: Object.freeze(intervals),
  });
}
