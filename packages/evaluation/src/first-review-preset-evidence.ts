import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import {
  groupedReceiptReport,
  type GroupedReceiptInput,
  type GroupedReceiptReport,
} from './grouped-receipt-report.js';

/** Independently supplied admission evidence for one recorded run and case. */
export interface SyntheticReviewAdmission {
  readonly runId: string;
  readonly caseId: string;
  readonly corpusDigest: string;
  readonly configurationDigest: string;
  readonly headDigest: string;
  readonly admittedAtMs: number;
  readonly failedAtMs: number | null;
}

/** Independently supplied, verified publication evidence, including publisher retries. */
export interface VerifiedReviewPublication {
  readonly runId: string;
  readonly caseId: string;
  readonly corpusDigest: string;
  readonly configurationDigest: string;
  readonly headDigest: string;
  readonly receiptId: string;
  readonly publishedAtMs: number;
  readonly verified: true;
}

export interface FirstReviewPresetEvidenceInput {
  readonly receipts: readonly GroupedReceiptInput[];
  readonly admissions: readonly SyntheticReviewAdmission[];
  readonly publications: readonly VerifiedReviewPublication[];
  readonly asOfMs: number;
  readonly deadlineMs: number;
}

export interface FirstReviewPresetEvidenceReport extends Omit<GroupedReceiptReport, 'groups'> {
  groups: Array<
    GroupedReceiptReport['groups'][number] & {
      missingAdmissionCount: number;
      firstReview: {
        sampleCount: number;
        pending: number;
        failed: number;
        late: number;
        durationsMs: number[];
      };
    }
  >;
}

type Binding = Pick<
  SyntheticReviewAdmission,
  'runId' | 'caseId' | 'corpusDigest' | 'configurationDigest' | 'headDigest'
>;
const keyOf = (v: Binding) =>
  JSON.stringify([v.runId, v.caseId, v.corpusDigest, v.configurationDigest, v.headDigest]);
const safeTime = (v: number) => Number.isSafeInteger(v) && v >= 0;

/**
 * Adds synthetic, independently supplied first-review observations to validated
 * grouped receipt identities. This function performs no I/O and never uses replay
 * elapsedMs or dry-run completion as publication evidence.
 */
export function firstReviewPresetEvidence(
  input: FirstReviewPresetEvidenceInput,
): FirstReviewPresetEvidenceReport {
  evaluationDocumentDigest(input);
  if (
    !Array.isArray(input.receipts) ||
    !Array.isArray(input.admissions) ||
    !Array.isArray(input.publications) ||
    !safeTime(input.asOfMs) ||
    !safeTime(input.deadlineMs)
  )
    throw new Error('Invalid first-review evidence input');

  const report = groupedReceiptReport(input.receipts);
  const runs = new Map<
    string,
    { receipt: EvaluationReceipt; groupKey: string; cases: Map<string, string> }
  >();
  for (const item of input.receipts) {
    const r = item.receipt;
    const gk = JSON.stringify([
      r.corpusDigest,
      item.configuration.agent,
      item.configuration.agentVersion,
      item.configuration.preset,
      item.configuration.presetVersion,
      item.configuration.model,
      item.configuration.modelVersion,
    ]);
    const cases = new Map<string, string>(
      r.results.map((result: EvaluationReceipt['results'][number]) => [
        result.caseId,
        result.headDigest,
      ]),
    );
    if (!runs.has(r.runId)) runs.set(r.runId, { receipt: r, groupKey: gk, cases });
  }
  const groupSamples = new Map<string, SyntheticReviewAdmission[]>();
  const admissionsByKey = new Map<string, SyntheticReviewAdmission>();
  for (const a of input.admissions) {
    const run = runs.get(a.runId);
    const bindingKey = keyOf(a);
    if (
      !run ||
      run.receipt.corpusDigest !== a.corpusDigest ||
      run.receipt.configurationDigest !== a.configurationDigest ||
      run.cases.get(a.caseId) !== a.headDigest ||
      !safeTime(a.admittedAtMs) ||
      a.admittedAtMs > input.asOfMs ||
      (a.failedAtMs !== null && (!safeTime(a.failedAtMs) || a.failedAtMs < a.admittedAtMs)) ||
      admissionsByKey.has(bindingKey)
    )
      throw new Error('Invalid or conflicting admission binding');
    admissionsByKey.set(bindingKey, a);
    const samples = groupSamples.get(run.groupKey) ?? [];
    samples.push(a);
    groupSamples.set(run.groupKey, samples);
  }

  const publicationIds = new Map<string, string>();
  const receiptTimes = new Map<string, number[]>();
  for (const p of input.publications) {
    const bindingKey = keyOf(p);
    const admission = admissionsByKey.get(bindingKey);
    const run = runs.get(p.runId);
    if (
      p.verified !== true ||
      !admission ||
      !run ||
      typeof p.receiptId !== 'string' ||
      p.receiptId.length === 0 ||
      p.receiptId.trim() !== p.receiptId ||
      !safeTime(p.publishedAtMs) ||
      p.publishedAtMs < admission.admittedAtMs
    )
      throw new Error('Invalid or unbound verified publication');
    const idKey = JSON.stringify([bindingKey, p.receiptId]);
    const prior = publicationIds.get(idKey);
    if (prior !== undefined) {
      if (prior !== String(p.publishedAtMs)) throw new Error('Conflicting publication receipt');
      continue;
    }
    publicationIds.set(idKey, String(p.publishedAtMs));
    const times = receiptTimes.get(bindingKey) ?? [];
    times.push(p.publishedAtMs);
    receiptTimes.set(bindingKey, times);
  }

  const missingAdmissionsByGroup = new Map<string, number>();
  for (const [runId, run] of runs) {
    if (run.receipt.outcome.status !== 'completed') continue;
    let missing = missingAdmissionsByGroup.get(run.groupKey) ?? 0;
    for (const [caseId, headDigest] of run.cases) {
      const bindingKey = keyOf({
        runId,
        caseId,
        corpusDigest: run.receipt.corpusDigest,
        configurationDigest: run.receipt.configurationDigest,
        headDigest,
      });
      if (!admissionsByKey.has(bindingKey)) missing++;
    }
    missingAdmissionsByGroup.set(run.groupKey, missing);
  }

  return {
    ...report,
    groups: report.groups.map((group) => {
      const groupKey = JSON.stringify([
        group.corpusDigest,
        group.configuration.agent,
        group.configuration.agentVersion,
        group.configuration.preset,
        group.configuration.presetVersion,
        group.configuration.model,
        group.configuration.modelVersion,
      ]);
      const samples = groupSamples.get(groupKey) ?? [];
      let pending = 0;
      let failed = 0;
      let late = 0;
      const durationsMs: number[] = [];
      for (const a of samples) {
        const key = keyOf(a);
        const confirmed = (receiptTimes.get(key) ?? []).filter((time) => time <= input.asOfMs);
        if (confirmed.length) {
          const duration = Math.min(...confirmed) - a.admittedAtMs;
          durationsMs.push(duration);
          if (duration > input.deadlineMs) late++;
        } else {
          if (a.failedAtMs !== null && a.failedAtMs <= input.asOfMs) failed++;
          else pending++;
          if (input.asOfMs - a.admittedAtMs > input.deadlineMs) late++;
        }
      }
      durationsMs.sort((a, b) => a - b);
      return {
        ...group,
        missingAdmissionCount: missingAdmissionsByGroup.get(groupKey) ?? 0,
        firstReview: { sampleCount: samples.length, pending, failed, late, durationsMs },
      };
    }),
  };
}
