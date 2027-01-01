// @vitest-environment jsdom
import axe from 'axe-core';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentStages, type AgentStagesData } from '../app/dashboard-preview/review/agent-stages';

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
  await act(async () => root.render(view));
}

function aggregateRegion(card: Element) {
  return card.querySelector('[role="status"]')!;
}

async function audit() {
  const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations).toEqual([]);
}

it('announces only changed aggregate values and retains their visible text', async () => {
  const card = (data: Partial<AgentStagesData> = {}) => (
    <AgentStages
      agent={{
        id: 'east',
        name: 'Security',
        status: 'running',
        steps: [],
        ...data,
      }}
    />
  );
  await render(card());
  const region = aggregateRegion(container);
  expect(region.textContent).toBe('Security (east): Running');
  await render(card());
  expect(region.textContent).toBe('Security (east): Running');

  await render(card({ findingCount: 0, unresolvedCount: 0, severityCounts: { high: 1 } }));
  expect(region.textContent).toBe(
    'Security (east): Running Security (east) totals updated: Findings 0, Unresolved 0, Blocker Not available, High 1, Medium Not available, Low Not available, Info Not available.',
  );
  expect(container.textContent).toContain('Findings0');
  expect(container.textContent).toContain('Unresolved0');
  await audit();
  const updatedMessage = region.textContent;
  await render(card({ findingCount: 0, unresolvedCount: 0, severityCounts: { high: 1 } }));
  expect(region.textContent).toBe(updatedMessage);

  await render(card({ findingCount: 1, unresolvedCount: 0, severityCounts: { high: 1 } }));
  expect(region.textContent).toContain('totals updated: Findings 1.');
  await render(card({ findingCount: 1, unresolvedCount: 0, severityCounts: { medium: 1 } }));
  expect(region.textContent).toContain('totals updated: High Not available, Medium 1.');
  await render(card({ findingCount: null, unresolvedCount: 0, severityCounts: { medium: 1 } }));
  expect(region.textContent).toContain('totals updated: Findings Not available.');
  await render(card({ findingCount: 0, unresolvedCount: 0, severityCounts: { medium: 1 } }));
  expect(region.textContent).toContain('totals updated: Findings 0.');
  await audit();
});

it('tracks same named cards by their mounted identity and ignores step changes', async () => {
  const card = (id: string, findingCount: number, stepVote: string | null) => (
    <AgentStages
      key={id}
      agent={{
        id,
        name: 'Review',
        status: 'completed',
        findingCount,
        unresolvedCount: 0,
        severityCounts: { low: findingCount },
        steps: [{ id: 'step', model: 'Atlas', vote: stepVote }],
      }}
    />
  );
  const view = (east: number, west: number, vote: string | null = null) => (
    <>
      {card('east', east, null)}
      {card('west', west, vote)}
    </>
  );
  await render(view(2, 2));
  const [east, west] = Array.from(container.querySelectorAll('article'), aggregateRegion);
  await render(view(2, 2, 'Agree'));
  expect(east?.textContent).toBe('Review (east): Completed');
  expect(west?.textContent).toBe('Review (west): Completed');
  await render(view(3, 2, 'Agree'));
  expect(east?.textContent).toContain('Review (east) totals updated: Findings 3, Low 3.');
  expect(west?.textContent).toBe('Review (west): Completed');
  await audit();
});
