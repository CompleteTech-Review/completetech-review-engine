// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.test/"}
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import TenantDashboard from '../app/dashboard/[tenantId]/tenant-dashboard';

const tenant = '11111111-1111-1111-1111-111111111111';
const repository = '22222222-2222-2222-2222-222222222222';
const session = { tenantId: tenant, user: { id: '1', login: 'user' }, csrf: 'a'.repeat(43) };
const snapshot = {
  state: 'ready',
  servedAtMs: 1000,
  observedAtMs: 1000,
  expiresAtMs: 121000,
  repositories: [{ repositoryId: repository, fullName: 'org/repo' }],
};
const review = (id: number, status: string, decision: string | null = null) => ({
  id: `33333333-3333-3333-3333-${String(id).padStart(12, '0')}`,
  headSha: String(id).padStart(40, 'a'),
  status,
  decision,
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function mount(reviews: () => unknown | Promise<unknown>) {
  vi.useFakeTimers();
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/session')) return Response.json(session);
    if (url.endsWith('/auth/repositories')) return Response.json(snapshot);
    return Response.json(await reviews());
  });
  vi.stubGlobal('fetch', fetcher);
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  await act(async () => root.render(<TenantDashboard tenantId={tenant} />));
  return { node, root, fetcher };
}

it('announces the loaded displayed list, keeping decision separate from execution state', async () => {
  let resolveReviews!: (value: unknown) => void;
  const pendingReviews = new Promise<unknown>((resolve) => {
    resolveReviews = resolve;
  });
  const { node, root } = await mount(() => pendingReviews);
  const button = [...node.querySelectorAll('button')].find((item) =>
    item.textContent?.includes('Show reviews'),
  )!;
  expect(node.textContent).not.toContain('Review outcomes in displayed list');
  await act(async () => button.click());
  expect(node.textContent).toContain('Loading reviews…');
  await act(async () =>
    resolveReviews({
      reviews: [
        review(1, 'queued'),
        review(2, 'running'),
        review(3, 'completed', 'blocking'),
        review(4, 'blocked'),
        review(5, 'future-state', 'blocking'),
      ],
    }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(node.textContent).toContain(
    'Review outcomes in displayed list: queued 1, active 1, completed 1, blocked 1, unknown 1.',
  );
  expect(node.textContent).toContain('completed · blocking');
  expect(node.querySelector('[aria-atomic="true"]')?.getAttribute('aria-live')).toBe('polite');
  await act(async () => root.unmount());
});

it('shows loading and empty states and removes the summary when collapsed', async () => {
  let response: unknown = { reviews: [] };
  const { node, root } = await mount(() => response);
  const button = [...node.querySelectorAll('button')].find((item) =>
    item.textContent?.includes('Show reviews'),
  )!;
  await act(async () => {
    button.click();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(node.textContent).toContain('No reviews available.');
  expect(node.textContent).toContain(
    'Review outcomes in displayed list: queued 0, active 0, completed 0, blocked 0, unknown 0.',
  );
  response = { reviews: [review(1, 'completed')] };
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(node.textContent).toContain('completed 1');
  await act(async () => button.click());
  expect(node.textContent).not.toContain('Review outcomes in displayed list');
  await act(async () => root.unmount());
});

it('removes prior counts on failed refresh and revoked access', async () => {
  let mode: 'ok' | 'failed' | 'revoked' = 'ok';
  vi.useFakeTimers();
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/session')) return Response.json(session);
    if (url.endsWith('/auth/repositories')) return Response.json(snapshot);
    if (mode === 'revoked') return new Response(null, { status: 403 });
    if (mode === 'failed') return new Response('{}', { status: 503 });
    return Response.json({ reviews: [review(1, 'completed')] });
  });
  vi.stubGlobal('fetch', fetcher);
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  await act(async () => root.render(<TenantDashboard tenantId={tenant} />));
  await act(async () => {
    [...node.querySelectorAll('button')]
      .find((item) => item.textContent?.includes('Show reviews'))!
      .click();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(node.textContent).toContain('completed 1');
  mode = 'failed';
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(node.textContent).not.toContain('completed 1');
  expect(node.textContent).toContain('Reviews are unavailable.');
  mode = 'revoked';
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(node.textContent).not.toContain('Review outcomes in displayed list');
  expect(node.textContent).toContain('We couldn’t verify your current access.');
  await act(async () => root.unmount());
});
