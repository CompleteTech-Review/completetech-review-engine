import { describe, expect, it } from 'vitest';
import {
  projectReviewStages,
  type ReviewStageObservation,
} from '../app/dashboard-preview/review/stage-projection';
import type { WorkflowCompletionLedger, WorkflowDocument } from '@ctr/core';

const digest = 'a'.repeat(64);
const document: WorkflowDocument = {
  schemaVersion: 1,
  key: 'review',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'fork', type: 'parallel_branch', dependsOn: ['start'], config: { maxConcurrency: 2 } },
    { id: 'zeta', type: 'routing', dependsOn: ['fork'], config: { preset: 'standard' } },
    { id: 'alpha', type: 'routing', dependsOn: ['fork'], config: { preset: 'standard' } },
    { id: 'join', type: 'consensus', dependsOn: ['zeta', 'alpha'], config: { strategy: 'all' } },
    { id: 'end', type: 'finish', dependsOn: ['join'], config: {} },
  ],
};
const ledger = (records: WorkflowCompletionLedger['records']): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records,
});
const success = (nodeId: string) => ({ nodeId, status: 'succeeded' as const });

describe('review stage ledger projection', () => {
  it('projects every node and dependency with failed, prevented, waiting and ready states', () => {
    const projection = projectReviewStages(
      document,
      digest,
      ledger([success('start'), success('fork'), { nodeId: 'alpha', status: 'failed' }]),
    );
    expect(projection.available).toBe(true);
    expect(projection.stages.map(({ id, status }) => [id, status])).toEqual([
      ['start', 'completed'],
      ['fork', 'completed'],
      ['zeta', 'ready'],
      ['alpha', 'failed'],
      ['join', 'prevented'],
      ['end', 'prevented'],
    ]);
    expect(projection.stages.find(({ id }) => id === 'join')?.dependsOn).toEqual(['zeta', 'alpha']);
  });

  it('keeps a join waiting until every fork branch completes and ignores definition order', () => {
    const reordered = { ...document, nodes: [...document.nodes].reverse() };
    const projection = projectReviewStages(
      reordered,
      digest,
      ledger([success('start'), success('fork'), success('alpha')]),
    );
    expect(projection.stages.find(({ id }) => id === 'join')?.status).toBe('waiting');
    expect(projection.stages.find(({ id }) => id === 'zeta')?.status).toBe('ready');
  });

  it('marks running only for a supplemental observation matching the pin', () => {
    const observation: ReviewStageObservation = {
      nodeId: 'alpha',
      key: 'review',
      version: 1,
      contentDigest: digest,
      status: 'running',
    };
    const matching = projectReviewStages(
      document,
      digest,
      ledger([success('start'), success('fork')]),
      [observation],
    );
    expect(matching.stages.find(({ id }) => id === 'alpha')?.status).toBe('running');
    const wrongPin = projectReviewStages(
      document,
      digest,
      ledger([success('start'), success('fork')]),
      [{ ...observation, contentDigest: 'b'.repeat(64) }],
    );
    expect(wrongPin.stages.find(({ id }) => id === 'alpha')?.status).toBe('ready');
  });

  it.each([
    ['duplicate completion', [success('start'), success('start')]],
    ['wrong digest', [], 'b'.repeat(64)],
  ])('returns unavailable for invalid history: %s', (_label, records, pinnedDigest = digest) => {
    const projection = projectReviewStages(
      document,
      pinnedDigest as string,
      ledger(records as WorkflowCompletionLedger['records']),
    );
    expect(projection.available).toBe(false);
    expect(projection.stages).toEqual([]);
  });
});
