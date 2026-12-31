import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  reviewResticFilterGroupAlignment,
  type ResticFilterGroupAlignmentInput,
  type ResticFilterGroupAssessment,
  type ResticFilterGroupFinding,
  type ResticFilterGroupPolicy,
} from '../src/restic-filter-group-alignment.js';

interface Evidence {
  assessment: ResticFilterGroupAssessment;
  findings: readonly ResticFilterGroupFinding[];
}

interface CorpusCase {
  id: string;
  inventory: string;
  inventoryComplete: boolean;
  membershipResolved: boolean;
  policy: ResticFilterGroupPolicy;
  expected: Evidence;
}

interface Corpus {
  version: number;
  inventories: Record<string, ResticFilterGroupAlignmentInput['members']>;
  cases: CorpusCase[];
}

const path = new URL(
  '../../../fixtures/evaluation/restic-filter-eligibility-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as Corpus;

function inputFor(item: CorpusCase): ResticFilterGroupAlignmentInput {
  const members = corpus.inventories[item.inventory];
  if (!members) throw new Error(`Missing inventory for ${item.id}`);
  return {
    inventoryComplete: item.inventoryComplete,
    membershipResolved: item.membershipResolved,
    policies: [item.policy],
    members,
  };
}

type Label = Evidence & { id: string };

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  for (const observed of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observed));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function replay(cases: readonly CorpusCase[]) {
  const expected: Label[] = [];
  const actual: Label[] = [];
  const unavailable: string[] = [];
  for (const item of cases) {
    const { id } = item;
    const report = reviewResticFilterGroupAlignment(inputFor(item));
    expect(report.checkerVersion, id).toBe('1.0.0');
    expect(report.agentId, id).toBe('recovery-guard');
    expect(report.evidenceLevel, id).toBe('model_inferred');
    expect(report.assessments, id).toStrictEqual([item.expected.assessment]);
    expect(report.findings, id).toStrictEqual(item.expected.findings);

    const { status } = item.expected.assessment;
    if (status === 'unknown' || status === 'unresolved-membership') {
      unavailable.push(id);
      continue;
    }
    expected.push({ id, ...item.expected });
    actual.push({ id, assessment: report.assessments[0]!, findings: report.findings });
  }
  return { expected, actual, unavailable };
}

describe('Restic filter eligibility corpus v1', () => {
  it('holds the inventory, scope and keep count fixed when changing the tag clause', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'all-tags-empty',
      'any-tag-aligned',
      'daily-partial',
      'incomplete',
      'independent-clean',
      'known-empty',
      'other-path-partial',
      'unknown-tags',
      'unresolved',
    ]);
    const byId = (id: string) => corpus.cases.find((item) => item.id === id)!;
    const empty = byId('all-tags-empty');
    expect(empty.expected.assessment.status).toBe('filtered-empty');
    expect(empty.policy.retentionCount).toBe(2);
    for (const id of ['any-tag-aligned', 'daily-partial']) {
      const before = byId(id);
      const filters = { ...before.policy.filters, tags: empty.policy.filters.tags! };
      expect(inputFor(empty)).toStrictEqual({
        ...inputFor(before),
        policies: [{ ...before.policy, filters }],
      });
    }
  });

  it('checks exact evidence for every case and scores only conclusive labels', () => {
    const { expected, actual, unavailable } = replay(corpus.cases);
    expect(unavailable.sort()).toEqual(['incomplete', 'unknown-tags', 'unresolved']);
    const metrics = score(expected, actual);
    console.info('Restic filter eligibility v1', { ...metrics, unavailable });
    expect(metrics).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    const uncertain = replay(corpus.cases.filter(({ id }) => unavailable.includes(id)));
    expect(score(uncertain.expected, uncertain.actual)).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
    });
  });

  it('counts a same-count snapshot substitution as a miss and an extra', () => {
    const { expected, actual } = replay(corpus.cases);
    const wrong = structuredClone(expected);
    const partial = wrong.find(({ id }) => id === 'daily-partial')!;
    expect(partial.assessment.eligibleSnapshotIds).toEqual(['s1']);
    // s2 has the right path and daily tag but belongs to the other host.
    partial.assessment = { ...partial.assessment, eligibleSnapshotIds: ['s2'] };
    expect(score(wrong, actual)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
    expect(score(expected, [...actual, actual[0]!])).toMatchObject({
      truePositives: 6,
      falsePositives: 1,
      falseNegatives: 0,
    });
  });
});
