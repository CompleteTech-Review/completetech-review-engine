// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.test/"}
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import TenantDashboard from '../app/dashboard/[tenantId]/tenant-dashboard';

const tenant = '11111111-1111-1111-1111-111111111111';
const alphaRepoId = '22222222-2222-2222-2222-222222222222';
const betaRepoId = '33333333-3333-3333-3333-333333333333';
const sharedHeadSha = 'a'.repeat(40);
const shortHeadSha = sharedHeadSha.slice(0, 12);

const session = { tenantId: tenant, user: { id: '1', login: 'user' }, csrf: 'a'.repeat(43) };
const snapshot = {
  state: 'ready',
  servedAtMs: 1000,
  observedAtMs: 1000,
  expiresAtMs: 241000,
  repositories: [
    { repositoryId: alphaRepoId, fullName: 'org/alpha' },
    { repositoryId: betaRepoId, fullName: 'org/beta' },
  ],
};

const alphaStaleReview = {
  id: '40000000-0000-4000-8000-000000000001',
  headSha: sharedHeadSha,
  status: 'completed',
  decision: 'block',
  routing: {
    tableVersion: 'routing-stale',
    policy: 'policy-stale',
    selectedAgents: ['legacy', 'audit', 'docs'],
    mandatoryAgents: ['legacy'],
    depth: 4,
    risk: 'critical',
    tiers: { legacy: 'stale-tier', audit: 'fallback', docs: 'lightweight' },
    fusionGroups: [['audit', 'docs']],
    justification: 'Stale alpha routing must never attach after reopen.',
  },
};

const alphaFreshReview = {
  id: '40000000-0000-4000-8000-000000000002',
  headSha: sharedHeadSha,
  status: 'completed',
  decision: 'allow',
  routing: {
    tableVersion: 'routing-alpha-v2',
    policy: 'policy-alpha',
    selectedAgents: ['security', 'quality', 'docs'],
    mandatoryAgents: ['security'],
    depth: 2,
    risk: 'medium',
    tiers: { security: 'critical', quality: 'standard', docs: 'lightweight' },
    fusionGroups: [['quality', 'docs']],
    justification: 'Alpha reopened routing uses standard quality and docs fusion.',
  },
};

const betaReview = {
  id: '50000000-0000-4000-8000-000000000001',
  headSha: sharedHeadSha,
  status: 'completed',
  decision: 'review',
  routing: {
    tableVersion: 'routing-beta-v1',
    policy: 'policy-beta',
    selectedAgents: ['api', 'tests', 'perf'],
    mandatoryAgents: ['tests'],
    depth: 1,
    risk: 'low',
    tiers: { api: 'focused', tests: 'strict', perf: 'baseline' },
    fusionGroups: [['api', 'perf']],
    justification: 'Beta keeps its own API and performance fusion group.',
  },
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function panelFor(root: HTMLElement, repoName: string): HTMLElement {
  const button = [...root.querySelectorAll('button')].find((el) =>
    el.textContent?.includes(`for ${repoName}`),
  );
  if (!button) throw new Error(`Missing toggle button for ${repoName}`);
  const item = button.closest('li');
  if (!item) throw new Error(`Missing repository container for ${repoName}`);
  return item;
}

function toggleButtonFor(root: HTMLElement, repoName: string): HTMLButtonElement {
  const button = [...root.querySelectorAll('button')].find((el) =>
    el.textContent?.includes(`for ${repoName}`),
  );
  if (!button) throw new Error(`Missing toggle button for ${repoName}`);
  return button as HTMLButtonElement;
}

async function flushMicrotasks() {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve();
  }
}

it('isolates parallel expanded repositories sharing a head SHA across late resolution and omitted routing', async () => {
  vi.useFakeTimers();

  const delayedAlpha = deferredResponse();
  let alphaCalls = 0;
  let alphaSignal: AbortSignal | undefined;
  let alphaResponse: unknown = { reviews: [alphaFreshReview] };
  let betaResponse: unknown = { reviews: [betaReview] };
  let sessionChecks = 0;

  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/auth/repositories')) return Response.json(snapshot);
    if (url.endsWith('/session')) {
      sessionChecks++;
      return Response.json(session);
    }
    if (url.endsWith(`/repositories/${alphaRepoId}/reviews`)) {
      alphaCalls++;
      if (alphaCalls === 1) {
        alphaSignal = init?.signal ?? undefined;
        return delayedAlpha.promise;
      }
      return Response.json(alphaResponse);
    }
    if (url.endsWith(`/repositories/${betaRepoId}/reviews`)) {
      return Response.json(betaResponse);
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetcher);

  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);

  await act(async () => {
    root.render(<TenantDashboard tenantId={tenant} />);
  });

  // Expand alpha first so its initial request starts and stays delayed while we expand beta.
  await act(async () => {
    toggleButtonFor(node, 'org/alpha').click();
    await flushMicrotasks();
  });
  await act(async () => {
    toggleButtonFor(node, 'org/beta').click();
    await flushMicrotasks();
  });
  expect(alphaCalls).toBe(1);
  expect(alphaSignal?.aborted).toBe(false);

  // Collapse alpha while its old request is still pending. The aborted read ends that cycle cleanly.
  await act(async () => {
    toggleButtonFor(node, 'org/alpha').click();
    await flushMicrotasks();
  });
  expect(alphaSignal?.aborted).toBe(true);
  expect(panelFor(node, 'org/alpha').textContent).not.toContain('Loading reviews');

  // Advance to the next polling cycle so beta completes and renders its own routing record.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();
  });

  // Verify beta's completed review payload rendered.
  const betaText = panelFor(node, 'org/beta').textContent ?? '';
  expect(betaText).toContain(`Review ${shortHeadSha}`);
  expect(betaText).toContain('routing-beta-v1');
  expect(betaText).toContain('policy-beta');
  expect(betaText).toContain('api: focused, tests: strict, perf: baseline');
  expect(betaText).toContain('api, perf');
  expect(betaText).toContain('Beta keeps its own API and performance fusion group.');

  // Reopen alpha and advance to the next polling cycle so it receives the newer response.
  await act(async () => {
    toggleButtonFor(node, 'org/alpha').click();
    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();
  });
  expect(alphaCalls).toBe(2);

  const alphaReopenedText = panelFor(node, 'org/alpha').textContent ?? '';
  expect(alphaReopenedText).toContain(`Review ${shortHeadSha}`);
  expect(alphaReopenedText).toContain('routing-alpha-v2');
  expect(alphaReopenedText).toContain('policy-alpha');
  expect(alphaReopenedText).toContain('security: critical, quality: standard, docs: lightweight');
  expect(alphaReopenedText).toContain('quality, docs');
  expect(alphaReopenedText).toContain(
    'Alpha reopened routing uses standard quality and docs fusion.',
  );

  // Neighboring beta keeps its distinct routing record for the same head SHA.
  const betaStillText = panelFor(node, 'org/beta').textContent ?? '';
  expect(betaStillText).toContain(`Review ${shortHeadSha}`);
  expect(betaStillText).toContain('routing-beta-v1');
  expect(betaStillText).toContain('api: focused, tests: strict, perf: baseline');
  expect(betaStillText).toContain('api, perf');
  expect(betaStillText).toContain('Beta keeps its own API and performance fusion group.');
  expect(betaStillText).not.toContain('routing-alpha-v2');
  expect(betaStillText).not.toContain('security: critical');

  // Resolve alpha's old delayed request LAST with stale routing details.
  await act(async () => {
    delayedAlpha.resolve(Response.json({ reviews: [alphaStaleReview] }));
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(0);
  });

  for (const repoName of ['org/alpha', 'org/beta']) {
    const text = panelFor(node, repoName).textContent ?? '';
    expect(text).not.toContain('routing-stale');
    expect(text).not.toContain('policy-stale');
    expect(text).not.toContain('legacy: stale-tier');
    expect(text).not.toContain('audit, docs');
    expect(text).not.toContain('Stale alpha routing must never attach after reopen.');
  }

  expect(panelFor(node, 'org/alpha').textContent).toContain('routing-alpha-v2');
  expect(panelFor(node, 'org/beta').textContent).toContain('routing-beta-v1');

  // Refresh where alpha omits optional routing entirely while beta remains populated.
  alphaResponse = {
    reviews: [
      {
        id: alphaFreshReview.id,
        headSha: sharedHeadSha,
        status: 'completed',
        decision: 'allow',
      },
    ],
  };
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();
  });

  const alphaOmittedText = panelFor(node, 'org/alpha').textContent ?? '';
  expect(alphaOmittedText).toContain(`Review ${shortHeadSha}`);
  expect(alphaOmittedText).not.toContain('No routing details recorded.');
  expect(alphaOmittedText).not.toContain('Routing table');
  expect(alphaOmittedText).not.toContain('Selected agents');
  expect(alphaOmittedText).not.toContain('Mandatory agents');
  expect(alphaOmittedText).not.toContain('Tiers');
  expect(alphaOmittedText).not.toContain('Fusion groups');
  expect(alphaOmittedText).not.toContain('routing-alpha-v2');
  expect(alphaOmittedText).not.toContain(
    'Alpha reopened routing uses standard quality and docs fusion.',
  );

  const betaPopulatedText = panelFor(node, 'org/beta').textContent ?? '';
  expect(betaPopulatedText).toContain(`Review ${shortHeadSha}`);
  expect(betaPopulatedText).toContain('routing-beta-v1');
  expect(betaPopulatedText).toContain('policy-beta');
  expect(betaPopulatedText).toContain('api: focused, tests: strict, perf: baseline');
  expect(betaPopulatedText).toContain('api, perf');
  expect(betaPopulatedText).toContain('Beta keeps its own API and performance fusion group.');

  // Refresh where alpha returns a passive record omitting optional metadata fields while beta stays populated.
  alphaResponse = {
    reviews: [
      {
        id: alphaFreshReview.id,
        headSha: sharedHeadSha,
        status: 'completed',
        decision: 'allow',
        routing: {
          tableVersion: 'routing-alpha-minimal',
          selectedAgents: ['security'],
          mandatoryAgents: ['security'],
          depth: 1,
          justification: null,
        },
      },
    ],
  };
  betaResponse = { reviews: [betaReview] };
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();
  });

  const alphaMinimalText = panelFor(node, 'org/alpha').textContent ?? '';
  expect(alphaMinimalText).toContain('routing-alpha-minimal');
  expect(alphaMinimalText).toContain('security');
  expect(alphaMinimalText).not.toContain('Policy');
  expect(alphaMinimalText).not.toContain('Tiers');
  expect(alphaMinimalText).not.toContain('Risk');
  expect(alphaMinimalText).not.toContain('Fusion groups');
  expect(alphaMinimalText).not.toContain('Justification');

  expect(panelFor(node, 'org/beta').textContent).toContain('routing-beta-v1');
  expect(panelFor(node, 'org/beta').textContent).toContain(
    'Beta keeps its own API and performance fusion group.',
  );
  expect(sessionChecks).toBeGreaterThanOrEqual(4);

  await act(async () => {
    root.unmount();
  });
});
