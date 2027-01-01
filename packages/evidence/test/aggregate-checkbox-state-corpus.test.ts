import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  mapAriaCheckboxGroupState,
  type AriaCheckboxGroupObservation,
  type AriaCheckboxNode,
} from '../src/aria-checkbox-group-state.js';
import type { AriaExecutionProvenance, AriaRuleMapping } from '../src/aria-rule-evidence.js';
import type { ChangedFile } from '../src/changed-lines.js';

type Labels = Pick<ReturnType<typeof mapAriaCheckboxGroupState>, 'evaluations' | 'diagnostics'>;
interface PullRequest {
  id: string;
  nodes: AriaCheckboxNode[];
  groups: AriaCheckboxGroupObservation[];
  changedFiles: ChangedFile[];
  expected: Labels;
}

const path = new URL(
  '../../../fixtures/evaluation/aggregate-checkbox-state-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
  version: number;
  provenance: AriaExecutionProvenance;
  mappings: { version: string; rules: AriaRuleMapping[] };
  cases: PullRequest[];
};

function replay(pr: PullRequest) {
  return mapAriaCheckboxGroupState(
    corpus.provenance,
    corpus.mappings,
    pr.nodes,
    pr.groups,
    pr.changedFiles,
  );
}

// Diagnostics omit document and state. Each parent has a unique source location within its PR.
function findings(prId: string, { evaluations, diagnostics }: Labels) {
  return diagnostics.map((diagnostic) => {
    const parents = evaluations.filter(
      (item) =>
        item.rule === diagnostic.rule && isDeepStrictEqual(item.location, diagnostic.location),
    );
    expect(parents, prId).toHaveLength(1);
    expect(parents[0], prId).toMatchObject({ status: 'mismatch', changeMatch: 'changed_line' });
    return { prId, parent: parents[0], diagnostic };
  });
}

type Finding = ReturnType<typeof findings>[number];

function score(expected: Finding[], actual: Finding[]) {
  const remaining = [...expected];
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('AccessFirst aggregate checkbox state corpus v1', () => {
  it('pins the version and synthetic PR inventory', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'pr-controls-only',
      'pr-incomplete-membership',
      'pr-missing-child',
      'pr-stale-checked',
      'pr-stale-mixed-shared-ids',
      'pr-unknown-child',
      'pr-updated-parent',
    ]);
  });

  it.each(corpus.cases)('checks each parent and mapped diagnostic in $id', (pr) => {
    const result = replay(pr);
    expect(result.mappingVersion).toBe(corpus.mappings.version);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.evaluations).toHaveLength(pr.groups.length);
    expect(result.evaluations).toStrictEqual(pr.expected.evaluations);
    expect(result.diagnostics).toStrictEqual(pr.expected.diagnostics);
  });

  it('scores exact matches once and rejects a result moved to the corrected PR', () => {
    const expected = corpus.cases.flatMap((pr) => findings(pr.id, pr.expected));
    const actual = corpus.cases.flatMap((pr) => findings(pr.id, replay(pr)));
    const measured = score(expected, actual);
    console.info('AccessFirst aggregate checkbox scores', measured);
    expect(measured).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const moved = actual.map((finding) =>
      finding.prId === 'pr-stale-checked' ? { ...finding, prId: 'pr-updated-parent' } : finding,
    );
    expect(score(expected, moved)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
