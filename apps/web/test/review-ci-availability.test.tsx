// @vitest-environment jsdom
import axe from 'axe-core';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentStages, type AgentStagesData } from '../app/dashboard-preview/review/agent-stages';
import {
  CI_AVAILABILITY_LABELS,
  CI_AVAILABILITY_TEXT,
} from '../app/dashboard-preview/review/ci-availability';
import ReviewPage from '../app/dashboard-preview/review/page';
import { ReviewSummary } from '../app/dashboard-preview/review/review-summary';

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
        <button>Review details</button>
        {view}
      </>,
    );
  });
}

function liveStatuses() {
  return Array.from(container.querySelectorAll('[role="status"]'));
}

async function audit() {
  // jsdom has no layout or canvas for contrast checks.
  const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations).toEqual([]);
}

describe('review CI availability preview', () => {
  it('renders mixed CI availability states in both cards and summary on the preview page', async () => {
    await render(<ReviewPage />);

    const summary = container.querySelector('section[aria-labelledby="customer-ci-availability"]');
    const timelines = container.querySelector('section[aria-label="Agent timelines"]');
    expect(summary).not.toBeNull();
    expect(timelines).not.toBeNull();

    // All three states appear once in the summary and once in the matching agent card.
    for (const state of ['unknown', 'none', 'available'] as const) {
      expect(summary?.textContent?.split(CI_AVAILABILITY_TEXT[state]).length).toBe(2);
      expect(timelines?.textContent?.split(CI_AVAILABILITY_TEXT[state]).length).toBe(2);
      expect(summary?.textContent).toContain(CI_AVAILABILITY_LABELS[state]);
      expect(timelines?.textContent).toContain(CI_AVAILABILITY_LABELS[state]);
    }

    // Completed stages never imply customer tests were run.
    expect(CI_AVAILABILITY_TEXT.none).toContain('did not run customer tests');
    expect(CI_AVAILABILITY_TEXT.available).toContain(
      'does not establish test execution or finding reproduction',
    );
    expect(CI_AVAILABILITY_TEXT.unknown).toContain('Do not treat this as absence');
  });

  it('treats missing or null CI availability as unknown rather than empty', () => {
    const agents: AgentStagesData[] = [
      { name: 'Alpha', status: 'completed', steps: [] },
      { name: 'Beta', status: 'completed', ciAvailability: null, steps: [] },
    ];
    const html = renderToStaticMarkup(
      <>
        <ReviewSummary agents={agents} />
        {agents.map((agent) => (
          <AgentStages key={agent.name} agent={agent} />
        ))}
      </>,
    );

    expect(html.split(CI_AVAILABILITY_TEXT.unknown).length - 1).toBe(4);
    expect(html).not.toContain(CI_AVAILABILITY_TEXT.none);
  });

  it('keeps duplicate display names distinct by ID in summary and cards', async () => {
    const agents: AgentStagesData[] = [
      {
        id: 'east',
        name: 'Security',
        status: 'completed',
        ciAvailability: { state: 'available' },
        steps: [],
      },
      {
        id: 'west',
        name: 'Security',
        status: 'completed',
        ciAvailability: { state: 'none' },
        steps: [],
      },
    ];

    await render(
      <>
        <ReviewSummary agents={agents} />
        {agents.map((agent) => (
          <AgentStages key={agent.id} agent={agent} />
        ))}
      </>,
    );

    const summaryEntries = Array.from(
      container.querySelectorAll('section[aria-labelledby="customer-ci-availability"] dl > div'),
    );
    expect(summaryEntries).toHaveLength(2);
    expect(summaryEntries[0]?.querySelector('dt')?.textContent).toBe('Security (east)');
    expect(summaryEntries[0]?.querySelector('dd')?.textContent).toContain(
      CI_AVAILABILITY_TEXT.available,
    );
    expect(summaryEntries[1]?.querySelector('dt')?.textContent).toBe('Security (west)');
    expect(summaryEntries[1]?.querySelector('dd')?.textContent).toContain(
      CI_AVAILABILITY_TEXT.none,
    );

    const cards = Array.from(container.querySelectorAll('article'));
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain(CI_AVAILABILITY_TEXT.available);
    expect(cards[1]?.textContent).toContain(CI_AVAILABILITY_TEXT.none);

    await audit();
  });

  it('updates unknown to empty in both card and summary without replacing live regions or stealing focus', async () => {
    const view = (state: 'unknown' | 'none') => {
      const agent: AgentStagesData = {
        id: 'quality',
        name: 'Quality',
        status: 'completed',
        ciAvailability: { state },
        steps: [],
      };
      return (
        <>
          <ReviewSummary agents={[agent]} />
          <AgentStages agent={agent} />
        </>
      );
    };

    await render(view('unknown'));
    const [cardStatus, timelineStatus] = liveStatuses();
    expect(cardStatus?.textContent).toBe('Quality (quality): Completed');
    expect(timelineStatus?.textContent).toBe('');
    expect(container.textContent).toContain(CI_AVAILABILITY_TEXT.unknown);

    const button = container.querySelector('button')!;
    button.focus();

    await render(view('none'));
    const [nextCardStatus, nextTimelineStatus] = liveStatuses();
    expect(nextCardStatus).toBe(cardStatus);
    expect(nextTimelineStatus).toBe(timelineStatus);
    expect(document.activeElement).toBe(button);

    const summaryDd = container.querySelector(
      'section[aria-labelledby="customer-ci-availability"] dd',
    );
    const cardCi = container.querySelector('article');
    expect(summaryDd?.textContent).toContain(CI_AVAILABILITY_TEXT.none);
    expect(cardCi?.textContent).toContain(CI_AVAILABILITY_TEXT.none);
    expect(container.textContent).not.toContain(CI_AVAILABILITY_TEXT.unknown);

    await audit();
  });
});
