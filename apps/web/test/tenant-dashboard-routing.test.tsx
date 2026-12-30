// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.test/"}
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import TenantDashboard from '../app/dashboard/[tenantId]/tenant-dashboard';

const tenant = '11111111-1111-1111-1111-111111111111';
const repositoryId = '22222222-2222-2222-2222-222222222222';
const session = { tenantId: tenant, user: { id: '1', login: 'user' }, csrf: 'a'.repeat(43) };
const snapshot = {
  state: 'ready',
  servedAtMs: 1000,
  observedAtMs: 1000,
  expiresAtMs: 241000,
  repositories: [{ repositoryId, fullName: 'org/repo' }],
};
const firstReview = {
  id: '30000000-0000-4000-8000-000000000001',
  headSha: 'a'.repeat(40),
  status: 'completed',
  decision: 'allow',
  routing: {
    tableVersion: 'routing-v1',
    selectedAgents: ['security', 'quality', 'docs'],
    mandatoryAgents: ['security'],
    depth: 3,
    risk: 'high',
    tiers: { security: 'critical', quality: 'standard', docs: 'lightweight' },
    fusionGroups: [['quality', 'docs']],
    justification: 'High risk changes need security review.',
  },
};
const secondReview = {
  id: '30000000-0000-4000-8000-000000000002',
  headSha: 'b'.repeat(40),
  status: 'completed',
  decision: 'review',
  routing: {
    tableVersion: 'routing-v2',
    selectedAgents: ['api', 'tests', 'docs'],
    mandatoryAgents: ['tests'],
    depth: 1,
    risk: 'low',
    tiers: { api: 'standard', tests: 'focused', docs: 'lightweight' },
    fusionGroups: [['api', 'docs']],
    justification: 'A focused API and test pass is sufficient.',
  },
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it('renders routing per review and clears stale details on refresh and denial', async () => {
  vi.useFakeTimers();
  let response: unknown = { reviews: [firstReview, secondReview] };
  let denied = false;
  const reviewResponseStatuses: number[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/auth/repositories')) return Response.json(snapshot);
    if (url.endsWith('/session')) return Response.json(session);
    if (url.endsWith('/reviews') && denied) {
      reviewResponseStatuses.push(403);
      return new Response(null, { status: 403 });
    }
    if (url.endsWith('/reviews')) reviewResponseStatuses.push(200);
    return Response.json(response);
  });
  vi.stubGlobal('fetch', fetcher);
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  await act(async () => {
    root.render(<TenantDashboard tenantId={tenant} />);
  });
  await act(async () => {
    [...node.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Show reviews'))!
      .click();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });

  const reviews = () =>
    [...node.querySelectorAll('strong')]
      .filter((heading) => heading.textContent?.startsWith('Review '))
      .map((heading) => heading.closest('li')!);
  const first = () => reviews().find((item) => item.textContent?.includes('a'.repeat(12)))!;
  const second = () => reviews().find((item) => item.textContent?.includes('b'.repeat(12)))!;
  expect(node.textContent).toContain('Review aaaaaaaaaaaa');
  expect(first().textContent).toContain('security, quality, docs');
  expect(first().textContent).toContain('Mandatory agentssecurity');
  expect(first().textContent).toContain('Riskhigh');
  expect(first().textContent).toContain('Depth3');
  expect(first().textContent).toContain('security: critical, quality: standard, docs: lightweight');
  expect(first().textContent).toContain('Fusion groupsquality, docs');
  expect(first().textContent).toContain('High risk changes need security review.');
  expect(second().textContent).toContain('api, tests, docs');
  expect(second().textContent).toContain('Mandatory agentstests');
  expect(second().textContent).toContain('Risklow');
  expect(second().textContent).toContain('Depth1');
  expect(second().textContent).toContain('api: standard, tests: focused, docs: lightweight');
  expect(second().textContent).toContain('api, docs');
  expect(second().textContent).toContain('A focused API and test pass is sufficient.');

  response = {
    reviews: [
      {
        id: firstReview.id,
        headSha: firstReview.headSha,
        status: 'completed',
        decision: 'allow',
        routing: null,
      },
      {
        id: secondReview.id,
        headSha: secondReview.headSha,
        status: 'completed',
        decision: 'review',
      },
    ],
  };
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(first().textContent).toContain('No routing details recorded.');
  expect(first().textContent).not.toContain('High risk changes need security review.');
  expect(second().textContent).not.toContain('No routing details recorded.');
  expect(second().textContent).not.toContain('A focused API and test pass is sufficient.');
  expect(second().textContent).not.toContain('api: standard, tests: focused, docs: lightweight');

  response = {
    reviews: [
      { id: firstReview.id, headSha: firstReview.headSha, status: 'completed', decision: 'allow' },
      {
        id: secondReview.id,
        headSha: secondReview.headSha,
        status: 'completed',
        decision: 'review',
      },
    ],
  };
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(reviews()).toHaveLength(2);
  expect(node.textContent).not.toContain('No routing details recorded.');
  expect(node.textContent).not.toContain('Selected agents');
  expect(node.textContent).not.toContain('Mandatory agents');
  expect(node.textContent).not.toContain('High risk changes need security review.');
  expect(node.textContent).not.toContain('A focused API and test pass is sufficient.');

  response = { reviews: [firstReview, secondReview] };
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(node.textContent).toContain('High risk changes need security review.');
  expect(node.textContent).toContain('A focused API and test pass is sufficient.');
  denied = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(reviewResponseStatuses.at(-1)).toBe(403);
  expect(node.textContent).toContain('We couldn’t verify your current access. Please try again.');
  expect(node.textContent).not.toContain('High risk changes need security review.');
  expect(node.textContent).not.toContain('A focused API and test pass is sufficient.');
  await act(async () => {
    root.unmount();
  });
});
