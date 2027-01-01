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
        <button>Review details</button>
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
    expect(region.querySelector('ol')).toBeNull();
  }
  for (const list of container.querySelectorAll('ol')) {
    expect(list.closest('[aria-live], [role="status"]')).toBeNull();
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

it('updates the same card and stage regions through queued, running and terminal states', async () => {
  const view = (status: 'queued' | 'running' | 'completed' | 'blocked' | 'skipped') => (
    <>
      <StageGraph stages={[{ id: 'scan', name: 'Review', dependsOn: [], status }]} />
      <AgentStages agent={{ name: 'Security', status, steps: [] }} />
    </>
  );
  await render(view('queued'));
  const [graph, card, timeline] = statuses();
  expect(graph?.textContent).toBe('');
  expect(card?.textContent).toBe('Security: Queued');
  expect(timeline?.textContent).toBe('');
  expect(container.querySelector('li strong')?.textContent).toBe('Queued');
  const button = container.querySelector('button')!;
  button.focus();
  await audit();

  for (const status of ['running', 'completed', 'blocked', 'skipped'] as const) {
    await render(view(status));
    const [nextGraph, nextCard, nextTimeline] = statuses();
    expect(nextGraph).toBe(graph);
    expect(nextCard).toBe(card);
    expect(nextTimeline).toBe(timeline);
    const label = status.charAt(0).toUpperCase() + status.slice(1);
    expect(graph?.textContent).toBe(`Review (scan) — ${label}.`);
    expect(card?.textContent).toBe(`Security: ${label}`);
    expect(timeline?.textContent).toBe('');
    expect(container.querySelector('li strong')?.textContent).toBe(label);
    expect(document.activeElement).toBe(button);
    await audit();
  }
});

it('matches stages by ID across reorders and reports only changed statuses', async () => {
  const first: Stage = { id: 'east', name: 'Scan', dependsOn: [], status: 'queued' };
  const second: Stage = { ...first, id: 'west', status: 'running' };
  const join: Stage = { id: 'join', name: 'Verify', dependsOn: ['east', 'west'] };
  await render(<StageGraph stages={[first, second, join]} />);
  const [graph] = statuses();
  expect(graph?.textContent).toBe('');
  const done: Stage = { ...second, status: 'completed' };
  await render(<StageGraph stages={[done, join, first]} />);
  expect(graph?.textContent).toBe('Scan (west) — Completed.');
  await expectQuietRefresh(<StageGraph stages={[{ ...done }, { ...join }, { ...first }]} />);
  await expectQuietRefresh(<StageGraph stages={[first, done, join]} />);
  expect(container.querySelector('ol li h3')?.textContent).toBe('Scan (east)');
  expect(container.querySelector('ol')?.textContent).toContain(
    'Depends on: Scan (east), Scan (west)',
  );
  await render(
    <StageGraph stages={[{ ...join, status: 'blocked' }, done, { ...first, status: 'skipped' }]} />,
  );
  expect(graph?.textContent).toBe('Verify (join) — Blocked. Scan (east) — Skipped.');
  await audit();
});

it('attributes a late vote to the right card and step even when names repeat', async () => {
  const first = { id: 'initial', model: 'Atlas', vote: 'Agree', findingCount: 1 };
  const second = { id: 'retry', model: 'Atlas', vote: null, findingCount: 0 };
  const agent = { name: 'Security', status: 'completed', steps: [first, second] } as const;
  const view = (steps: AgentStagesData['steps']) => (
    <>
      <AgentStages agent={{ ...agent, id: 'east' }} />
      <AgentStages agent={{ ...agent, id: 'west', steps }} />
    </>
  );
  await render(view(agent.steps));
  const [east, eastSteps, west, westSteps] = statuses();
  expect(east?.textContent).toBe('Security (east): Completed');
  expect(west?.textContent).toBe('Security (west): Completed');
  expect(eastSteps?.textContent).toBe('');
  expect(westSteps?.textContent).toBe('');
  const button = container.querySelector('button')!;
  button.focus();
  const voted = { ...second, vote: 'Comment' };
  await render(view([voted, first]));
  const current = statuses();
  expect(current[2]).toBe(west);
  expect(current[3]).toBe(westSteps);
  expect(west?.textContent).toBe('Security (west): Completed');
  expect(westSteps?.textContent).toBe('Security (west), Atlas (retry) — Vote Comment.');
  expect(eastSteps?.textContent).toBe('');
  const rows = container.querySelectorAll('article:last-child ol > li');
  expect(rows).toHaveLength(2);
  expect(rows[0]?.textContent).toContain('VoteComment');
  expect(rows[1]?.textContent).toContain('VoteAgree');
  await expectQuietRefresh(view([{ ...voted }, { ...first }]));
  await expectQuietRefresh(view([first, voted]));
  expect(document.activeElement).toBe(button);
  await audit();
});

it('keeps the region mounted from an empty timeline and distinguishes zero from absent results', async () => {
  const view = (steps: AgentStagesData['steps']) => (
    <AgentStages agent={{ name: 'Quality', status: 'running', steps }} />
  );
  await render(view([]));
  const [, timeline] = statuses();
  const step = { id: 'one', model: 'Atlas', contextMode: 'Full', vote: null };
  await render(view([step]));
  expect(timeline?.textContent).toBe('Quality, Atlas (one) — Context mode Full.');
  await render(view([{ ...step, findingCount: 0, elapsedMs: 0, costUsd: 0 }]));
  expect(statuses()[1]).toBe(timeline);
  expect(timeline?.textContent).toBe(
    'Quality, Atlas (one) — Findings 0, Elapsed 0 ms, Cost $0.00.',
  );
  await render(
    view([
      { ...step, id: 'two', vote: 'Agree' },
      { ...step, findingCount: 0, elapsedMs: 0, costUsd: 0 },
    ]),
  );
  expect(timeline?.textContent).toBe('Quality, Atlas (two) — Context mode Full, Vote Agree.');
  await audit();
});

it('clears a withdrawn result even when another pending step replaces its row', async () => {
  const pending = { id: 'one', model: 'Atlas' };
  const view = (steps: AgentStagesData['steps']) => (
    <AgentStages agent={{ name: 'Quality', status: 'running', steps }} />
  );
  await render(view([pending]));
  const [, timeline] = statuses();
  const result = { ...pending, vote: 'Agree' };
  await render(view([result]));
  expect(timeline?.textContent).toBe('Quality, Atlas (one) — Vote Agree.');
  await render(view([{ ...pending, id: 'two' }]));
  expect(timeline?.textContent).toBe('');
  await render(view([result]));
  expect(timeline?.textContent).toBe('Quality, Atlas (one) — Vote Agree.');
});
