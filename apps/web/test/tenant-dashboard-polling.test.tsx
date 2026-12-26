// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.test/"}
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import * as polling from '../app/dashboard/[tenantId]/review-polling';
import TenantDashboard from '../app/dashboard/[tenantId]/tenant-dashboard';

const tenant = '11111111-1111-1111-1111-111111111111';
const session = { tenantId: tenant, user: { id: '1', login: 'user' }, csrf: 'a'.repeat(43) };
const repositories = Array.from({ length: 10 }, (_, index) => ({
  repositoryId: `22222222-2222-2222-2222-${String(index).padStart(12, '0')}`,
  fullName: `org/repo-${index}`,
}));
const snapshot = {
  state: 'ready',
  servedAtMs: 1000,
  observedAtMs: 1000,
  expiresAtMs: 121000,
  repositories,
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

async function open(
  responder: (url: string, signal?: AbortSignal | null) => Response | Promise<Response>,
) {
  vi.useFakeTimers();
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/auth/repositories')) return Response.json(snapshot);
      return responder(url, init?.signal);
    }),
  );
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  await act(async () => {
    root.render(<TenantDashboard tenantId={tenant} />);
  });
  for (const button of [...node.querySelectorAll('button')].filter((b) =>
    b.textContent?.includes('Show reviews'),
  ))
    await act(async () => {
      button.click();
    });
  const count = (suffix: string) => urls.filter((url) => url.endsWith(suffix)).length;
  return { node, root, urls, count };
}

it('makes a bounded number of requests when ten repositories are expanded', async () => {
  const { root, urls } = await open((url) =>
    url.endsWith('/session') ? Response.json(session) : Response.json({ reviews: [] }),
  );
  const start = urls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  const requests = urls.slice(start);
  const sessions = requests.filter((url) => url.endsWith('/session')).length;
  const reviews = requests.filter((url) => url.endsWith('/reviews')).length;
  // Four more cycles in a minute, each with two session checks and at most three review reads.
  expect(sessions).toBe(8);
  expect(reviews).toBeLessThanOrEqual(12);
  expect(reviews).toBeGreaterThan(0);
  await act(async () => {
    root.unmount();
  });
});

it('stops requesting until the retry time when the service is rate limited', async () => {
  let limited = false;
  const { node, root, urls } = await open((url) =>
    limited
      ? new Response('{}', { status: 503, headers: { 'retry-after': '60' } })
      : url.endsWith('/session')
        ? Response.json(session)
        : Response.json({ reviews: [] }),
  );
  limited = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(node.textContent).toContain('Access is unavailable. Retrying automatically.');
  const seen = urls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(59_000);
  });
  expect(urls.length).toBe(seen);
  limited = false;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(urls.length).toBeGreaterThan(seen);
  expect(node.textContent).not.toContain('Access is unavailable. Retrying automatically.');
  await act(async () => {
    root.unmount();
  });
});

it('does not poll from a second dashboard tab on top of the first', async () => {
  const { root, urls } = await open((url) =>
    url.endsWith('/session') ? Response.json(session) : Response.json({ reviews: [] }),
  );
  const second = document.createElement('div');
  document.body.append(second);
  const other = createRoot(second);
  await act(async () => {
    other.render(<TenantDashboard tenantId={tenant} />);
  });
  await act(async () => {
    second
      .querySelectorAll('button')
      .forEach((b) => b.textContent?.includes('Show reviews') && b.click());
  });
  const start = urls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(urls.slice(start).filter((url) => url.endsWith('/session')).length).toBeLessThanOrEqual(8);
  await act(async () => {
    other.unmount();
    root.unmount();
  });
});

it('pauses the whole batch when a review body drops after successful headers', async () => {
  let drop = false;
  const { root, urls } = await open((url) => {
    if (url.endsWith('/session')) return Response.json(session);
    if (!drop) return Response.json({ reviews: [] });
    drop = false;
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new TypeError('connection lost'));
        },
      }),
    );
  });
  drop = true;
  const start = urls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(29_999);
  });
  expect(urls.slice(start)).toEqual([
    expect.stringMatching(/\/session$/),
    expect.stringMatching(/\/reviews$/),
  ]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(urls[start + 2]).toMatch(/\/session$/);
  expect(urls[start + 3]).toMatch(/\/reviews$/);
  expect(urls[start + 3]).not.toBe(urls[start + 1]);
  await act(async () => {
    root.unmount();
  });
});

it('continues the batch and rechecks access after malformed review JSON', async () => {
  let malformed = false;
  const { root, count, node } = await open((url) => {
    if (url.endsWith('/session')) return Response.json(session);
    if (!malformed) return Response.json({ reviews: [] });
    malformed = false;
    return new Response('{');
  });
  malformed = true;
  const sessions = count('/session');
  const reviews = count('/reviews');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(count('/reviews') - reviews).toBe(3);
  expect(count('/session') - sessions).toBe(2);
  expect(node.textContent).toContain('Reviews are unavailable.');
  await act(async () => {
    root.unmount();
  });
});

it.each([
  ['review', 401],
  ['review', 403],
  ['session', 401],
  ['session', 403],
  ['session', 200],
] as const)('stops without recovery on invalid access (%s, HTTP %i)', async (source, status) => {
  const create = vi.spyOn(polling, 'createReviewRefresher');
  let deny = false;
  const { node, root, urls } = await open((url) => {
    const checking = url.endsWith('/session');
    if (deny && checking === (source === 'session')) {
      if (status === 200) return Response.json({ ...session, csrf: 'b'.repeat(43) });
      return new Response(null, { status });
    }
    return Response.json(checking ? session : { reviews: [] });
  });
  const [options] = create.mock.calls[0]!;
  const recovered = vi.spyOn(options, 'recovered');
  const start = urls.length;
  deny = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(node.textContent).toContain('Access is unavailable');
  expect(recovered).not.toHaveBeenCalled();
  expect(urls.slice(start)).toEqual([
    expect.stringMatching(/\/session$/),
    ...(source === 'review' ? [expect.stringMatching(/\/reviews$/)] : []),
  ]);
  await act(async () => {
    root.unmount();
  });
});

it.each([503, 403])(
  'ignores a pending session poll returning %i during a cross-tab recheck',
  async (status) => {
    const channel = {
      onmessage: null as ((event: MessageEvent) => void) | null,
      postMessage: vi.fn(),
      close: vi.fn(),
    };
    vi.stubGlobal('BroadcastChannel', function () {
      return channel;
    });
    let hold = false;
    let finish!: (response: Response) => void;
    const { node, root, count } = await open((url) => {
      if (!url.endsWith('/session')) return Response.json({ reviews: [] });
      if (hold)
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return Response.json(session);
    });
    hold = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    hold = false;
    const before = count('/session');
    await act(async () => {
      channel.onmessage!(new MessageEvent('message', { data: 'recheck' }));
      finish(new Response(null, { status }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(count('/session')).toBe(before + 2);
    expect(node.textContent).toContain('Your repositories');
    expect(node.textContent).not.toContain('Retrying automatically');
    expect(node.querySelector('[aria-hidden="false"]')).not.toBeNull();
    await act(async () => {
      root.unmount();
    });
  },
);

it.each([
  ['session', 'headers'],
  ['session', 'body'],
  ['reviews', 'headers'],
  ['reviews', 'body'],
])('releases the lock and backs off on stalled %s %s', async (endpoint, stage) => {
  let held = false;
  vi.stubGlobal('navigator', {
    locks: {
      async request(_key: string, run: () => Promise<void>) {
        held = true;
        try {
          await run();
        } finally {
          held = false;
        }
      },
    },
  });
  let stall = false;
  let pending: AbortSignal | null | undefined;
  const { root, urls, node } = await open((url, signal) => {
    if (stall && url.endsWith('/' + endpoint)) {
      stall = false;
      pending = signal;
      if (stage === 'headers') return new Promise<Response>(() => {});
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{'));
          },
        }),
      );
    }
    return Response.json(url.endsWith('/session') ? session : { reviews: [] });
  });
  try {
    stall = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(24_999);
    });
    expect(held).toBe(true);
    expect(pending?.aborted).toBe(false);
    const seen = urls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(pending?.aborted).toBe(true);
    expect(held).toBe(false);
    if (endpoint === 'session')
      expect(node.textContent).toContain('Access is unavailable. Retrying automatically.');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_999);
    });
    expect(urls).toHaveLength(seen);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(urls[seen]).toMatch(/\/session$/);
    expect(urls[seen + 1]).toMatch(/\/reviews$/);
    expect(urls[seen + 1]).not.toBe(urls[seen - 1]);
    expect(node.textContent).not.toContain('Access is unavailable. Retrying automatically.');
    expect(node.textContent).toContain('No reviews available.');
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});
