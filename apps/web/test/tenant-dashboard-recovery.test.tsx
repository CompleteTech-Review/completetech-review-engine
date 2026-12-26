// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.test/"}
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import TenantDashboard from '../app/dashboard/[tenantId]/tenant-dashboard';

const tenant = '11111111-1111-1111-1111-111111111111';
const repo = '22222222-2222-2222-2222-222222222222';
const session = { tenantId: tenant, user: { id: '1', login: 'user' }, csrf: 'a'.repeat(43) };
const snapshot = {
  state: 'ready',
  servedAtMs: 1000,
  observedAtMs: 1000,
  expiresAtMs: 121000,
  repositories: [{ repositoryId: repo, fullName: 'org/repo' }],
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it('hides data during a session outage and recovers expanded reviews after revalidation', async () => {
  vi.useFakeTimers();
  let fail = false;
  let sessions = 0;
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/session')) {
      sessions++;
      return new Response(JSON.stringify(session), { status: fail ? 503 : 200 });
    }
    if (url.endsWith('/auth/repositories')) return Response.json(snapshot);
    return Response.json({ reviews: [] });
  });
  vi.stubGlobal('fetch', fetcher);
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  await act(async () => {
    root.render(<TenantDashboard tenantId={tenant} />);
  });
  const button = [...node.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Show reviews'),
  )!;
  await act(async () => {
    button.click();
  });
  expect(button.getAttribute('aria-expanded')).toBe('true');
  fail = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000);
  });
  expect(node.textContent).toContain('Access is unavailable. Retrying automatically.');
  expect(button.closest('[aria-hidden]')?.getAttribute('aria-hidden')).toBe('true');
  const prior = sessions;
  fail = false;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000);
  });
  expect(sessions).toBeGreaterThanOrEqual(prior + 2);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(button.closest('[aria-hidden]')?.getAttribute('aria-hidden')).toBe('false');
  expect(node.textContent).not.toContain('Access is unavailable. Retrying automatically.');
  await act(async () => {
    root.unmount();
  });
});

it.each(['Sign out', 'Refresh access'])(
  'allows %s while review requests keep failing after a session outage',
  async (action) => {
    vi.useFakeTimers();
    let sessionOutage = false;
    let reviewOutage = false;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/session'))
        return new Response(JSON.stringify(session), { status: sessionOutage ? 503 : 200 });
      if (url.endsWith('/auth/repositories') || url.endsWith('/auth/repositories/refresh'))
        return Response.json(snapshot);
      if (url.endsWith('/auth/logout')) return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ reviews: [] }), { status: reviewOutage ? 503 : 200 });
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
        .find((b) => b.textContent?.includes('Show reviews'))!
        .click();
    });
    sessionOutage = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    sessionOutage = false;
    reviewOutage = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(node.textContent).toContain('Access is unavailable. Retrying automatically.');
    const panel = node.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(panel.style.visibility).toBe('hidden');
    const visibleActions = [...node.querySelectorAll('button')].filter(
      (b) => !b.closest('[aria-hidden="true"]'),
    );
    expect(visibleActions.map((b) => b.textContent)).toEqual(['Refresh access', 'Sign out']);
    await act(async () => {
      visibleActions.find((b) => b.textContent === action)!.click();
    });
    if (action === 'Sign out') {
      expect(node.textContent).toContain('Sign in to continue');
      expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/auth/logout'))).toBe(true);
      const calls = fetcher.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30000);
      });
      expect(fetcher).toHaveBeenCalledTimes(calls);
    } else {
      expect(
        fetcher.mock.calls.some(([url]) => String(url).endsWith('/auth/repositories/refresh')),
      ).toBe(true);
      expect(node.textContent).toContain('Your repositories');
    }
    await act(async () => {
      root.unmount();
    });
  },
);

it.each(['503', 'network', 'abort', 'json'] as const)(
  'keeps repositories visible when closing the last review panel during a %s session failure',
  async (mode) => {
    vi.useFakeTimers();
    let holdNextSession = false;
    let inFlightSignal: AbortSignal | undefined;
    let settleSession: (() => void) | undefined;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/auth/repositories')) return Response.json(snapshot);
      if (url.endsWith('/reviews')) return Response.json({ reviews: [] });
      if (url.endsWith('/session') && holdNextSession) {
        holdNextSession = false;
        inFlightSignal = init?.signal ?? undefined;
        if (mode === 'json') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: () =>
              new Promise<unknown>((_resolve, reject) => {
                settleSession = () => reject(new DOMException('Aborted', 'AbortError'));
              }),
          } as Response;
        }
        return new Promise<Response>((resolve, reject) => {
          if (mode === 'abort') {
            inFlightSignal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
            return;
          }
          settleSession = () => {
            if (mode === '503') resolve(new Response('{}', { status: 503 }));
            else reject(new TypeError('network error'));
          };
        });
      }
      return Response.json(session);
    });
    vi.stubGlobal('fetch', fetcher);
    const node = document.createElement('div');
    document.body.append(node);
    const root = createRoot(node);
    try {
      await act(async () => {
        root.render(<TenantDashboard tenantId={tenant} />);
      });
      const toggle = [...node.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Show reviews'),
      )!;
      holdNextSession = true;
      await act(async () => {
        toggle.click();
      });
      expect(inFlightSignal).toBeDefined();
      await act(async () => {
        toggle.click();
      });
      expect(inFlightSignal?.aborted).toBe(true);
      await act(async () => {
        settleSession?.();
        await Promise.resolve();
      });
      expect(node.textContent).not.toContain('Access is unavailable. Retrying automatically.');
      const panel = toggle.closest('[aria-hidden]') as HTMLElement;
      expect(panel.getAttribute('aria-hidden')).toBe('false');
      expect(panel.style.visibility).toBe('visible');
      const callsAfterClose = fetcher.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(fetcher).toHaveBeenCalledTimes(callsAfterClose);
      expect(node.textContent).not.toContain('Access is unavailable. Retrying automatically.');
      expect(panel.getAttribute('aria-hidden')).toBe('false');
      // Reopening reviews after closing works normally without getting stuck.
      await act(async () => {
        toggle.click();
      });
      expect(node.textContent).toContain('No reviews available.');
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  },
);

it('keeps repositories visible when closing the last review panel during the second session check', async () => {
  vi.useFakeTimers();
  let sessionCount = 0;
  let secondSignal: AbortSignal | undefined;
  let resolveSecond: ((response: Response) => void) | undefined;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/auth/repositories')) return Response.json(snapshot);
    if (url.endsWith('/reviews')) return Response.json({ reviews: [] });
    sessionCount++;
    // Initial dashboard load makes 2 session calls; polling cycle calls 3 (pre) and 4 (post).
    if (sessionCount === 4) {
      secondSignal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        resolveSecond = resolve;
      });
    }
    return Response.json(session);
  });
  vi.stubGlobal('fetch', fetcher);
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  try {
    await act(async () => {
      root.render(<TenantDashboard tenantId={tenant} />);
    });
    const toggle = [...node.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Show reviews'),
    )!;
    await act(async () => {
      toggle.click();
    });
    expect(secondSignal).toBeDefined();
    await act(async () => {
      toggle.click();
    });
    expect(secondSignal?.aborted).toBe(true);
    await act(async () => {
      resolveSecond?.(new Response('{}', { status: 503 }));
      await Promise.resolve();
    });
    expect(node.textContent).not.toContain('Access is unavailable. Retrying automatically.');
    const panel = toggle.closest('[aria-hidden]') as HTMLElement;
    expect(panel.getAttribute('aria-hidden')).toBe('false');
    expect(panel.style.visibility).toBe('visible');
    const callsAfterClose = fetcher.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetcher).toHaveBeenCalledTimes(callsAfterClose);
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});
