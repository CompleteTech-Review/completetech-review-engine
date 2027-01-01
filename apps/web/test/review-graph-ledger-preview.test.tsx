// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import fixture from '../../../docs/examples/workflow-independent-dual-v1.json';
import { ledgerStages } from '../app/dashboard-preview/review/ledger-stages';
import { ReviewHeads, StageGraph } from '../app/dashboard-preview/review/stage-graph';

const document = WorkflowDocumentSchema.parse(fixture);
const contentDigest = createHash('sha256').update(JSON.stringify(document)).digest('hex');
const container = documentForTest();
const root = createRoot(container);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => act(() => root.render(null)));

function documentForTest() {
  const element = globalThis.document.createElement('div');
  globalThis.document.body.appendChild(element);
  return element;
}

function ledger(records: WorkflowCompletionLedger['records']): WorkflowCompletionLedger {
  return { key: document.key, version: document.version, contentDigest, records };
}

describe('review graph ledger preview', () => {
  it('renders the independent dual graph through fan-out, join and a failed branch rerender', () => {
    const fanOut = ledger([{ nodeId: 'start', status: 'succeeded' }]);
    const beforeBranches = ledger([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'parallel', status: 'succeeded' },
    ]);
    const oneBranchDone = ledger([
      ...beforeBranches.records,
      { nodeId: 'deep', status: 'succeeded' },
    ]);
    const joined = ledger([
      ...oneBranchDone.records,
      { nodeId: 'verifier', status: 'succeeded' },
      { nodeId: 'consensus', status: 'succeeded' },
      { nodeId: 'finish', status: 'succeeded' },
    ]);
    const branchFailed = ledger([
      ...beforeBranches.records,
      { nodeId: 'deep', status: 'succeeded' },
      { nodeId: 'verifier', status: 'failed' },
    ]);

    act(() =>
      root.render(
        <>
          <ReviewHeads current="head-a" reviewed="head-a" />
          <StageGraph stages={ledgerStages(document, contentDigest, fanOut)} />
        </>,
      ),
    );
    expect(container.textContent).toContain('Results match current head');
    expect(container.textContent).toContain('Deep (model turn)');
    expect(container.textContent).toContain('Depends on: Parallel (parallel branch) (parallel)');
    expect(container.textContent).toContain('No result');

    act(() =>
      root.render(
        <>
          <ReviewHeads current="head-b" reviewed="head-a" />
          <StageGraph stages={ledgerStages(document, contentDigest, beforeBranches)} />
        </>,
      ),
    );
    expect(container.textContent).toContain('Stale results');
    expect(container.textContent).toContain('Deep (model turn)');
    expect(container.textContent).toContain('No result');

    act(() =>
      root.render(<StageGraph stages={ledgerStages(document, contentDigest, oneBranchDone)} />),
    );
    expect(container.textContent).toContain('Deep (model turn)');
    expect(container.textContent).toContain('Completed');
    expect(container.textContent).toContain('No result');

    act(() => root.render(<StageGraph stages={ledgerStages(document, contentDigest, joined)} />));
    expect(container.textContent).toContain('Consensus (consensus)');
    expect(container.textContent).toContain('Finish (finish)');
    expect(container.textContent).toContain('Completed');

    act(() =>
      root.render(<StageGraph stages={ledgerStages(document, contentDigest, branchFailed)} />),
    );
    expect(container.textContent).toContain('Failed');
    expect(container.textContent).toContain('Blocked');
    expect(container.textContent).toContain('Consensus (consensus)');
    expect(ledgerStages(document, contentDigest, branchFailed).map(({ id }) => id)).toEqual(
      document.nodes.map(({ id }) => id),
    );
    expect(
      ledgerStages(document, contentDigest, branchFailed).map(({ id, dependsOn }) => ({
        id,
        dependsOn,
      })),
    ).toEqual(document.nodes.map(({ id, dependsOn }) => ({ id, dependsOn })));
  });

  it('rejects mismatched pins and duplicate completion records before projection', () => {
    const valid = ledger([{ nodeId: 'start', status: 'succeeded' }]);
    expect(() => ledgerStages(document, '0'.repeat(64), valid)).toThrow(
      'Workflow pin does not match completion ledger',
    );
    expect(() =>
      ledgerStages(document, contentDigest, {
        ...valid,
        records: [...valid.records, { nodeId: 'start', status: 'succeeded' }],
      }),
    ).toThrow('Unknown or duplicate completion node');
  });
});
