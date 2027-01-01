// @vitest-environment jsdom
import axe from 'axe-core';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentStages, type AgentStagesData } from '../app/dashboard-preview/review/agent-stages';
import { StageGraph, type Stage } from '../app/dashboard-preview/review/stage-graph';

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('main'));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(view: ReactElement) {
  await act(async () => {
    root.render(
      <>
        <h1>Review</h1>
        {view}
      </>,
    );
  });
}

async function audit() {
  // jsdom has no layout or canvas for contrast checks.
  const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations).toEqual([]);
}

function statuses() {
  const regions = Array.from(container.querySelectorAll('[role="status"]'));
  for (const region of regions) {
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.getAttribute('aria-atomic')).toBe('true');
  }
  return regions;
}

async function expectQuietRefresh(view: ReactElement) {
  const regions = statuses();
  const changed = vi.fn();
  const observer = new MutationObserver(changed);
  for (const region of regions) {
    observer.observe(region, { childList: true, characterData: true, subtree: true });
  }
  try {
    await render(view);
    const refreshed = statuses();
    expect(refreshed).toHaveLength(regions.length);
    regions.forEach((region, index) => expect(refreshed[index]).toBe(region));
    expect(changed).not.toHaveBeenCalled();
  } finally {
    observer.disconnect();
  }
}

it('announces newly available and changed context mode while keeping initial mount quiet', async () => {
  const view = (steps: AgentStagesData['steps']) => (
    <AgentStages agent={{ name: 'Security', status: 'running', steps }} />
  );
  const initial = { id: 'one', model: 'Atlas', vote: 'Agree' };
  await render(view([initial]));
  const [, timeline] = statuses();
  expect(timeline?.textContent).toBe('');

  await render(view([{ ...initial, contextMode: 'Full' }]));
  expect(timeline?.textContent).toBe('Security, Atlas (one) — Context mode Full.');

  await render(view([{ ...initial, contextMode: 'Summary' }]));
  expect(timeline?.textContent).toBe('Security, Atlas (one) — Context mode Summary.');

  await expectQuietRefresh(view([{ ...initial, contextMode: 'Summary' }]));
  await audit();
});

it('preserves text for votes, counts, latency and zero cost alongside context mode', async () => {
  const view = (steps: AgentStagesData['steps']) => (
    <AgentStages agent={{ name: 'Quality', status: 'running', steps }} />
  );
  const base = { id: 'one', model: 'Atlas' };
  await render(view([base]));
  const [, timeline] = statuses();
  expect(timeline?.textContent).toBe('');

  await render(
    view([
      {
        ...base,
        contextMode: 'Full',
        findingCount: 0,
        vote: 'Comment',
        elapsedMs: 0,
        costUsd: 0,
      },
    ]),
  );
  expect(timeline?.textContent).toBe(
    'Quality, Atlas (one) — Context mode Full, Findings 0, Vote Comment, Elapsed 0 ms, Cost $0.00.',
  );
  await audit();
});

it('announces a replacement model even with the same step ID and identical results', async () => {
  const view = (steps: AgentStagesData['steps']) => (
    <AgentStages agent={{ name: 'Security', status: 'completed', steps }} />
  );
  const shared = {
    id: 'step-1',
    contextMode: 'Full',
    findingCount: 1,
    vote: 'Agree',
    elapsedMs: 250,
    costUsd: 0.05,
  };
  await render(view([{ ...shared, model: 'Atlas' }]));
  const [, timeline] = statuses();
  expect(timeline?.textContent).toBe('');

  await render(view([{ ...shared, model: 'Orion' }]));
  expect(timeline?.textContent).toBe(
    'Security, Orion (step-1) — Context mode Full, Findings 1, Vote Agree, Elapsed 250 ms, Cost $0.05.',
  );

  await expectQuietRefresh(view([{ ...shared, model: 'Orion' }]));
  await audit();
});

it('keeps two steps sharing a model name independent', async () => {
  const view = (steps: AgentStagesData['steps']) => (
    <AgentStages agent={{ name: 'Review', status: 'running', steps }} />
  );
  const first = { id: 'first', model: 'Atlas', contextMode: 'Full', vote: 'Agree' };
  const second = { id: 'second', model: 'Atlas', contextMode: null, vote: null };
  await render(view([first, second]));
  const [, timeline] = statuses();
  expect(timeline?.textContent).toBe('');

  const updated = { ...second, contextMode: 'Incremental' };
  await render(view([first, updated]));
  expect(timeline?.textContent).toBe('Review, Atlas (second) — Context mode Incremental.');

  await expectQuietRefresh(view([updated, first]));
  await expectQuietRefresh(view([first, updated]));
  await audit();
});

it('clears withdrawn context and announces restoration including after pending model swap', async () => {
  const view = (steps: AgentStagesData['steps']) => (
    <AgentStages agent={{ name: 'Quality', status: 'running', steps }} />
  );
  const withContext = { id: 'one', model: 'Atlas', contextMode: 'Full', vote: 'Agree' };
  await render(view([{ id: 'one', model: 'Atlas', vote: 'Agree' }]));
  const [, timeline] = statuses();
  expect(timeline?.textContent).toBe('');

  await render(view([withContext]));
  expect(timeline?.textContent).toBe('Quality, Atlas (one) — Context mode Full.');

  // Withdraw contextMode: region clears so restoration triggers a change.
  await render(view([{ id: 'one', model: 'Atlas', vote: 'Agree' }]));
  expect(timeline?.textContent).toBe('');

  await render(view([withContext]));
  expect(timeline?.textContent).toBe('Quality, Atlas (one) — Context mode Full.');

  // Replace with a pending different model: region clears so restoring Atlas announces again.
  await render(view([{ id: 'one', model: 'Orion' }]));
  expect(timeline?.textContent).toBe('');

  await render(view([withContext]));
  expect(timeline?.textContent).toBe('Quality, Atlas (one) — Context mode Full, Vote Agree.');
  await audit();
});

it('distinguishes model replacement from simple row reorder', async () => {
  const view = (steps: AgentStagesData['steps']) => (
    <AgentStages agent={{ name: 'Security', status: 'running', steps }} />
  );
  const a = { id: 'a', model: 'Atlas', contextMode: 'Full', vote: 'Agree' };
  const b = { id: 'b', model: 'Beacon', contextMode: 'Summary', vote: 'Comment' };
  await render(view([a, b]));
  const [, timeline] = statuses();
  expect(timeline?.textContent).toBe('');

  await expectQuietRefresh(view([b, a]));
  await expectQuietRefresh(view([{ ...b }, { ...a }]));

  await render(view([{ ...b, model: 'Nova' }, a]));
  expect(timeline?.textContent).toBe('Security, Nova (b) — Context mode Summary, Vote Comment.');
  await audit();
});

it('keeps shared StageGraph announcing status changes without duplicate messages', async () => {
  const stages = (status: NonNullable<Stage['status']>): Stage[] => [
    { id: 'scan', name: 'Scan', dependsOn: [], status },
    { id: 'verify', name: 'Verify', dependsOn: ['scan'], status: 'pending' },
  ];
  await render(<StageGraph stages={stages('queued')} />);
  const [graph] = statuses();
  expect(graph?.textContent).toBe('');

  await render(<StageGraph stages={stages('running')} />);
  expect(graph?.textContent).toBe('Scan (scan) — Running.');

  await expectQuietRefresh(<StageGraph stages={stages('running')} />);
  await expectQuietRefresh(<StageGraph stages={[...stages('running')].reverse()} />);

  await render(<StageGraph stages={stages('completed')} />);
  expect(graph?.textContent).toBe('Scan (scan) — Completed.');
  await audit();
});
