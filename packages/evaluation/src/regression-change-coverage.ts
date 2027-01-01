import { evaluationDocumentDigest } from '@ctr/db';
import {
  receiptRegressionReport,
  type ReceiptRegressionPair,
  type ReceiptRegressionReport,
  type ReceiptRegressionSide,
} from './receipt-regression-report.js';
import type { RegressionPolicy } from './regression-policy.js';

/** Caller-trusted declaration of one changed prompt/workflow identity and its expected evidence. */
export interface RegressionChange {
  readonly identity: string;
  readonly oldRevision: string;
  readonly newRevision: string;
  readonly baselineReceiptDigest: string;
  readonly candidateReceiptDigest: string;
}

/** A submitted pair repeats every inventory binding so it cannot be reassigned implicitly. */
export interface RegressionChangeCandidate extends RegressionChange {
  readonly baseline: ReceiptRegressionSide;
  readonly candidate: ReceiptRegressionSide;
}

export interface RegressionChangeCoverageReport extends ReceiptRegressionReport {
  readonly status: ReceiptRegressionReport['status'];
  readonly missingChanges: string[];
}

const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9_./:-]{0,127}$/;
const REVISION = /^[A-Za-z0-9][A-Za-z0-9_./:@+-]{0,127}$/;
const SHA256 = /^[0-9a-f]{64}$/;

function validateChange(change: RegressionChange): void {
  evaluationDocumentDigest(change);
  if (
    Object.keys(change).sort().join(',') !==
      'baselineReceiptDigest,candidateReceiptDigest,identity,newRevision,oldRevision' ||
    typeof change.identity !== 'string' ||
    !IDENTITY.test(change.identity) ||
    typeof change.oldRevision !== 'string' ||
    !REVISION.test(change.oldRevision) ||
    typeof change.newRevision !== 'string' ||
    !REVISION.test(change.newRevision) ||
    change.oldRevision === change.newRevision ||
    typeof change.baselineReceiptDigest !== 'string' ||
    !SHA256.test(change.baselineReceiptDigest) ||
    typeof change.candidateReceiptDigest !== 'string' ||
    !SHA256.test(change.candidateReceiptDigest)
  )
    throw new Error('Invalid regression change inventory');
}

/** Require exact offline evidence coverage for an independently trusted change inventory. */
export function regressionChangeCoverage(
  inventory: readonly RegressionChange[],
  candidates: readonly RegressionChangeCandidate[],
  policy: RegressionPolicy,
): RegressionChangeCoverageReport {
  if (
    !Array.isArray(inventory) ||
    inventory.length > 10000 ||
    !Array.isArray(candidates) ||
    candidates.length > 10000
  )
    throw new Error('Invalid regression change coverage input');
  const expected = new Map<string, RegressionChange>();
  for (const entry of inventory) {
    validateChange(entry);
    if (expected.has(entry.identity)) throw new Error('Duplicate regression change identity');
    expected.set(entry.identity, JSON.parse(JSON.stringify(entry)) as RegressionChange);
  }

  const supplied = new Map<string, RegressionChangeCandidate>();
  const roster: ReceiptRegressionPair[] = [];
  for (const candidate of candidates) {
    evaluationDocumentDigest(candidate);
    if (
      Object.keys(candidate).sort().join(',') !==
      'baseline,baselineReceiptDigest,candidate,candidateReceiptDigest,identity,newRevision,oldRevision'
    )
      throw new Error('Invalid regression candidate shape');
    validateChange({
      identity: candidate.identity,
      oldRevision: candidate.oldRevision,
      newRevision: candidate.newRevision,
      baselineReceiptDigest: candidate.baselineReceiptDigest,
      candidateReceiptDigest: candidate.candidateReceiptDigest,
    });
    const declaration = expected.get(candidate.identity);
    if (!declaration || supplied.has(candidate.identity))
      throw new Error('Unlisted or duplicate regression candidate');
    if (
      candidate.oldRevision !== declaration.oldRevision ||
      candidate.newRevision !== declaration.newRevision ||
      candidate.baselineReceiptDigest !== declaration.baselineReceiptDigest ||
      candidate.candidateReceiptDigest !== declaration.candidateReceiptDigest ||
      evaluationDocumentDigest(candidate.baseline.receipt) !== declaration.baselineReceiptDigest ||
      evaluationDocumentDigest(candidate.candidate.receipt) !== declaration.candidateReceiptDigest
    )
      throw new Error('Regression candidate binding mismatch');
    supplied.set(candidate.identity, candidate);
    roster.push({
      identity: candidate.identity,
      baseline: candidate.baseline,
      candidate: candidate.candidate,
    });
  }

  const report = receiptRegressionReport(roster, policy);
  const missingChanges = [...expected.keys()].filter((identity) => !supplied.has(identity)).sort();
  const status =
    report.status === 'regressed'
      ? 'regressed'
      : missingChanges.length > 0 || report.status === 'not_comparable'
        ? 'not_comparable'
        : 'passed';
  return { ...report, status, missingChanges };
}
