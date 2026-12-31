/* eslint-disable @typescript-eslint/no-explicit-any -- The hook driver handles heterogeneous React hook slots and element props. */
import type * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// A small hook driver lets these client components run without a browser DOM.
const hooks = vi.hoisted(() => ({ current: null as any }));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useState: (initial: unknown) => hooks.current.state(initial),
  useRef: (initial: unknown) => hooks.current.ref(initial),
  useEffect: (fn: () => unknown, deps: unknown[]) => hooks.current.effect(fn, deps),
  useCallback: (fn: unknown, deps: unknown[]) => hooks.current.callback(fn, deps),
}));
import TenantDashboard from '../app/dashboard/[tenantId]/tenant-dashboard';
import WorkflowEditor from '../app/dashboard/[tenantId]/workflow-editor';

class Driver {
  slots: any[] = [];
  index = 0;
  pending: (() => void)[] = [];
  state(initial: unknown) {
    const i = this.index++;
    if (!(i in this.slots)) this.slots[i] = initial;
    return [
      this.slots[i],
      (value: any) => {
        this.slots[i] = typeof value === 'function' ? value(this.slots[i]) : value;
      },
    ];
  }
  ref(initial: unknown) {
    const i = this.index++;
    return (this.slots[i] ??= { current: initial });
  }
  callback(fn: unknown, deps: unknown[]) {
    const i = this.index++;
    const old = this.slots[i];
    if (!old || deps.some((value, n) => value !== old.deps[n])) this.slots[i] = { deps, fn };
    return this.slots[i].fn;
  }
  effect(fn: () => unknown, deps: unknown[]) {
    const i = this.index++;
    const old = this.slots[i];
    if (!old || deps.some((value, n) => value !== old.deps[n])) {
      this.pending.push(() => {
        old?.cleanup?.();
        this.slots[i] = { deps, cleanup: fn() };
      });
    }
  }
  render(component: (props: any) => any, props: any) {
    this.index = 0;
    hooks.current = this;
    const tree = component(props);
    for (const effect of this.pending.splice(0)) effect();
    return tree;
  }
}
function find(node: any, match: (node: any) => boolean): any {
  if (!node || typeof node !== 'object') return undefined;
  if (match(node)) return node;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const result = find(child, match);
    if (result) return result;
  }
}
const tenant = '11111111-1111-1111-1111-111111111111';
const session = { tenantId: tenant, user: { id: '1', login: 'user' }, csrf: 'a'.repeat(43) };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function setup() {
  const listeners = new Map<string, Set<() => void>>();
  const events: Record<string, () => void> = {};
  const doc = {
    visibilityState: 'visible',
    addEventListener: (name: string, fn: () => void) => {
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
        events[name] = () => {
          for (const listener of [...set!]) listener();
        };
      }
      set.add(fn);
    },
    removeEventListener: (name: string, fn: () => void) => {
      listeners.get(name)?.delete(fn);
    },
  };
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', {
    location: { protocol: 'https:' },
    localStorage: storage,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  const now = Date.now();
  const snapshot = {
    state: 'ready',
    servedAtMs: now,
    observedAtMs: now,
    expiresAtMs: now + 60000,
    repositories: [],
  };
  const fetcher = vi
    .fn()
    .mockImplementation((url: string) =>
      Promise.resolve(response(url.endsWith('/session') ? session : snapshot)),
    );
  vi.stubGlobal('fetch', fetcher);
  return { doc, events, fetcher, storage, store };
}
function mockChannels(queue?: Array<() => void>) {
  const channels: any[] = [];
  class Channel {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor() {
      channels.push(this);
    }
    postMessage(data: unknown) {
      for (const channel of channels) {
        if (channel === this) continue;
        const deliver = () => channel.onmessage?.({ data });
        if (queue) queue.push(deliver);
        else deliver();
      }
    }
    close() {
      channels.splice(channels.indexOf(this), 1);
    }
  }
  vi.stubGlobal('BroadcastChannel', Channel);
  (window as any).BroadcastChannel = Channel;
  return { Channel, channels };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function dashboardTab() {
  const driver = new Driver();
  const render = () => driver.render(TenantDashboard, { tenantId: tenant });
  render();
  return {
    click: (label: string) =>
      find(
        render(),
        (node) => node.type === 'button' && node.props.children === label,
      ).props.onClick(),
    signedOut: () => !!find(render(), (node) => node.props?.children === 'Sign in to continue'),
    ready: () => !!find(render(), (node) => node.props?.children === 'Your repositories'),
  };
}

describe('workflow dashboard lifecycle', () => {
  it('explains that model availability cannot be verified before a draft is validated', async () => {
    setup();
    const dashboard = new Driver();
    const render = () => dashboard.render(TenantDashboard, { tenantId: tenant });
    render();
    await flush();
    const props = find(render(), (node) => node.type === WorkflowEditor).props;
    const editor = new Driver();
    const tree = editor.render(WorkflowEditor, props);
    expect(
      find(
        tree,
        (node) =>
          node.type === 'p' &&
          node.props.children ===
            'Model availability for your organization cannot be verified yet. Model choices cannot be approved, and this editor cannot activate a workflow.',
      ),
    ).toBeTruthy();
    expect(find(tree, (node) => node.type === 'select')).toBeUndefined();
  });
  it('blocks a tab mounted after a refresh failure until a verified refresh retires it', async () => {
    const { fetcher, store } = setup();
    const { Channel } = mockChannels();
    const storedAtBroadcast: string[] = [];
    const post = Channel.prototype.postMessage;
    vi.spyOn(Channel.prototype, 'postMessage').mockImplementation(function (
      this: unknown,
      data: any,
    ) {
      if (data?.type === 'refresh-finish' && data.outcome === 'failed') {
        storedAtBroadcast.push([...store.values()].join('\n'));
      }
      return post.call(this, data);
    });
    const first = dashboardTab();
    await flush();
    expect(first.ready()).toBe(true);
    fetcher
      .mockResolvedValueOnce(response(session))
      .mockRejectedValueOnce(new TypeError('offline'));
    first.click('Refresh access');
    await flush();
    expect(first.ready()).toBe(false);
    expect(storedAtBroadcast).toHaveLength(1);
    expect(storedAtBroadcast[0]).not.toBe('');
    const saved = [...store.values()].join('\n');
    expect(saved).not.toContain(session.csrf);
    expect(saved).not.toContain(session.user.login);
    fetcher.mockClear();

    const second = dashboardTab();
    await flush();
    expect(second.ready()).toBe(false);
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringMatching(/repositories$/),
      expect.anything(),
    );

    second.click('Refresh access');
    await flush();
    await flush();
    expect([first.ready(), second.ready()]).toEqual([true, true]);
    expect(store.size).toBe(0);

    const third = dashboardTab();
    await flush();
    expect(third.ready()).toBe(true);
  });

  it('retires only failure IDs covered by a verified refresh and clears storage on sign-out', async () => {
    const { fetcher } = setup();
    mockChannels();
    const a = dashboardTab();
    await flush();
    fetcher
      .mockResolvedValueOnce(response(session))
      .mockRejectedValueOnce(new TypeError('offline'));
    a.click('Refresh access');
    await flush();

    const b = dashboardTab();
    await flush();
    expect(b.ready()).toBe(false);

    const post = deferredResponse();
    const freshSnapshot = await fetcher.getMockImplementation()!('/refresh');
    fetcher.mockResolvedValueOnce(response(session)).mockReturnValueOnce(post.promise);
    b.click('Refresh access');
    await flush();

    fetcher
      .mockResolvedValueOnce(response(session))
      .mockRejectedValueOnce(new TypeError('offline again'));
    a.click('Refresh access');
    await flush();

    fetcher.mockClear();
    post.resolve(freshSnapshot);
    await flush();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([false, false]);

    const c = dashboardTab();
    await flush();
    expect(c.ready()).toBe(false);
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringMatching(/repositories$/),
      expect.anything(),
    );

    fetcher.mockResolvedValueOnce(response({}, 401));
    c.click('Refresh access');
    await flush();
    expect(c.signedOut()).toBe(true);

    const afterSignIn = dashboardTab();
    await flush();
    expect(afterSignIn.ready()).toBe(true);
  });

  it('treats hiding during the refresh session GET as cancelled rather than a failure', async () => {
    const { doc, events, fetcher, store } = setup();
    mockChannels();
    const a = dashboardTab();
    const b = dashboardTab();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([true, true]);

    const pendingSession = deferredResponse();
    fetcher.mockClear().mockReturnValueOnce(pendingSession.promise);
    a.click('Refresh access');
    doc.visibilityState = 'hidden';
    events.visibilitychange!();
    pendingSession.resolve(response(session));
    await flush();
    expect(store.size).toBe(0);
    expect(fetcher).not.toHaveBeenCalledWith(expect.stringMatching(/refresh$/), expect.anything());

    doc.visibilityState = 'visible';
    events.visibilitychange!();
    await flush();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([true, true]);
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringMatching(/repositories$/),
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('keeps earlier failure IDs and real session GET errors when a refresh stops before POST', async () => {
    const { doc, events, fetcher } = setup();
    mockChannels();
    const a = dashboardTab();
    const b = dashboardTab();
    await flush();

    // An actual session GET failure still blocks ordinary reads until a verified refresh.
    fetcher.mockRejectedValueOnce(new TypeError('offline'));
    a.click('Refresh access');
    await flush();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([false, false]);

    // Hiding during a subsequent delayed successful session GET preserves that earlier failure ID.
    const pendingSession = deferredResponse();
    fetcher.mockClear().mockReturnValueOnce(pendingSession.promise);
    a.click('Refresh access');
    doc.visibilityState = 'hidden';
    events.visibilitychange!();
    pendingSession.resolve(response(session));
    await flush();

    doc.visibilityState = 'visible';
    events.visibilitychange!();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([false, false]);
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringMatching(/repositories$/),
      expect.anything(),
    );

    b.click('Refresh access');
    await flush();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([true, true]);
  });

  it('rejects both queued messages from a refresh predating a local failure', async () => {
    const { fetcher } = setup();
    const queue: Array<() => void> = [];
    mockChannels(queue);
    const deliver = () => queue.splice(0).forEach((send) => send());
    const a = dashboardTab();
    const b = dashboardTab();
    deliver();
    await flush();
    a.click('Refresh access');
    await flush();
    expect(queue).toHaveLength(2);
    fetcher
      .mockResolvedValueOnce(response(session))
      .mockRejectedValueOnce(new TypeError('offline'));
    b.click('Refresh access');
    await flush();
    fetcher.mockClear();
    deliver();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([false, false]);
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringMatching(/repositories$/),
      expect.anything(),
    );
    a.click('Refresh access');
    await flush();
    deliver();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([true, true]);
  });

  it('requires a ready refresh to have seen every outstanding failure', async () => {
    const { fetcher } = setup();
    const { Channel } = mockChannels();
    const observer = dashboardTab();
    await flush();
    const peer = new Channel();
    for (const id of ['first', 'second']) {
      peer.postMessage({ type: 'refresh-finish', id, outcome: 'failed' });
    }
    await flush();
    fetcher.mockClear();
    const refresh = (id: string, observed: string[]) => {
      peer.postMessage({ type: 'refresh-start', id, observed });
      peer.postMessage({ type: 'refresh-finish', id, observed, outcome: 'ready' });
    };
    refresh('partial', ['second']);
    await flush();
    expect(observer.ready()).toBe(false);
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringMatching(/repositories$/),
      expect.anything(),
    );
    refresh('retry', ['first', 'second']);
    await flush();
    expect(observer.ready()).toBe(true);
  });

  it.each(['cancelled', 'ready', 'timeout'])(
    'keeps a late peer start closed after logout invalidation (%s)',
    async (outcome) => {
      const { fetcher } = setup();
      const { Channel } = mockChannels();
      const observer = dashboardTab();
      await flush();
      const refreshing = new Channel();
      const signingOut = new Channel();
      signingOut.postMessage({ type: 'invalidate', id: 'logout' });
      let expire: (() => void) | undefined;
      window.setTimeout = ((fn: () => void) => {
        expire = fn;
        return 1;
      }) as typeof window.setTimeout;
      fetcher.mockClear();
      const old = { id: 'old', observed: [] };
      refreshing.postMessage({ type: 'refresh-start', ...old });
      if (outcome === 'timeout') expire?.();
      else refreshing.postMessage({ type: 'refresh-finish', ...old, outcome });
      await flush();
      expect(observer.ready()).toBe(false);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it('posts a verified refresh before reading again when both starts are queued', async () => {
    const { fetcher } = setup();
    const queue: Array<() => void> = [];
    mockChannels(queue);
    const deliver = () => queue.splice(0).forEach((send) => send());
    const a = dashboardTab();
    const b = dashboardTab();
    deliver();
    await flush();
    const original = fetcher.getMockImplementation()!;
    const post = deferredResponse();
    fetcher
      .mockClear()
      .mockImplementation((url: string) =>
        url.endsWith('/refresh') ? post.promise.then((result) => result.clone()) : original(url),
      );
    a.click('Refresh access');
    b.click('Refresh access');
    expect(queue).toHaveLength(2);
    deliver();
    await flush();
    deliver();
    await flush();
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringMatching(/refresh$/),
      expect.objectContaining({ method: 'POST', headers: { 'x-ctr-csrf': session.csrf } }),
    );
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringMatching(/repositories$/),
      expect.anything(),
    );
    expect([a.ready(), b.ready()]).toEqual([false, false]);
    post.resolve(await original('/refresh'));
    await flush();
    await flush();
    deliver();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([true, true]);
  });

  it.each(['local', 'peer'])(
    'rechecks a %s retry when a POST outlives failed logout',
    async (which) => {
      const { fetcher } = setup();
      mockChannels();
      const a = dashboardTab();
      const b = dashboardTab();
      await flush();
      const post = deferredResponse();
      fetcher.mockResolvedValueOnce(response(session)).mockReturnValueOnce(post.promise);
      a.click('Refresh access');
      await flush();
      fetcher.mockResolvedValueOnce(response(session)).mockResolvedValueOnce(response({}, 500));
      b.click('Sign out');
      await flush();
      const retry = which === 'local' ? a : b;
      retry.click('Refresh access');
      await flush();
      expect(retry.ready()).toBe(true);
      const original = fetcher.getMockImplementation()!;
      // The delayed response installs a denial cookie after the retry.
      fetcher
        .mockClear()
        .mockImplementation((url: string) =>
          url.endsWith('/repositories')
            ? Promise.resolve(response({ state: 'unavailable' }))
            : original(url),
        );
      post.resolve(response({ state: 'unavailable' }));
      await flush();
      await flush();
      expect(retry.ready()).toBe(false);
      expect(fetcher).toHaveBeenCalledWith(
        expect.stringMatching(/repositories$/),
        expect.objectContaining({ method: 'GET' }),
      );
    },
  );

  it('keeps both tabs closed after a network failure until a verified refresh succeeds', async () => {
    const { fetcher } = setup();
    const { Channel } = mockChannels();
    const a = dashboardTab();
    const b = dashboardTab();
    await flush();
    fetcher
      .mockResolvedValueOnce(response(session))
      .mockRejectedValueOnce(new TypeError('offline'));
    a.click('Refresh access');
    await flush();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([false, false]);
    new Channel().postMessage('recheck');
    await flush();
    expect([a.ready(), b.ready()]).toEqual([false, false]);
    b.click('Refresh access');
    await flush();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([true, true]);
  });

  it('keeps both tabs closed when an older refresh succeeds after a newer failure', async () => {
    const { fetcher } = setup();
    mockChannels();
    const a = dashboardTab();
    const b = dashboardTab();
    await flush();
    const post = deferredResponse();
    const snapshot = await fetcher.getMockImplementation()!('/refresh');
    fetcher.mockResolvedValueOnce(response(session)).mockReturnValueOnce(post.promise);
    a.click('Refresh access');
    await flush();
    fetcher
      .mockResolvedValueOnce(response(session))
      .mockRejectedValueOnce(new TypeError('offline'));
    b.click('Refresh access');
    await flush();
    fetcher.mockClear();
    post.resolve(snapshot);
    await flush();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([false, false]);
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringMatching(/repositories$/),
      expect.objectContaining({ method: 'GET' }),
    );
    a.click('Refresh access');
    await flush();
    await flush();
    expect([a.ready(), b.ready()]).toEqual([true, true]);
  });

  it.each(['missed', 'earlier'])(
    'ignores a ready finish after failure when its start was %s',
    async (start) => {
      const { fetcher } = setup();
      const { Channel } = mockChannels();
      const tab = dashboardTab();
      await flush();
      const peer = new Channel();
      if (start === 'earlier') peer.postMessage({ type: 'refresh-start', id: 'unseen' });
      peer.postMessage({ type: 'refresh-finish', id: 'failed', outcome: 'failed' });
      await flush();
      fetcher.mockClear();
      peer.postMessage({ type: 'refresh-finish', id: 'unseen', outcome: 'ready' });
      await flush();
      expect(tab.ready()).toBe(false);
      expect(fetcher).not.toHaveBeenCalledWith(
        expect.stringMatching(/repositories$/),
        expect.objectContaining({ method: 'GET' }),
      );
    },
  );

  it('still detects sign-out without reading cached repositories after a refresh error', async () => {
    const { fetcher, events } = setup();
    const tab = dashboardTab();
    await flush();
    fetcher
      .mockResolvedValueOnce(response(session))
      .mockRejectedValueOnce(new TypeError('offline'));
    tab.click('Refresh access');
    await flush();
    fetcher.mockClear().mockResolvedValueOnce(response({}, 401));
    events.visibilitychange!();
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(expect.stringMatching(/session$/), expect.anything());
    expect(tab.signedOut()).toBe(true);
  });

  it('retains draft across hide and restores only after the same verified session', async () => {
    const { doc, events, fetcher } = setup();
    const driver = new Driver();
    const render = () => driver.render(TenantDashboard, { tenantId: tenant });
    render();
    await flush();
    let editor = find(render(), (node) => node.type === WorkflowEditor);
    expect(editor).toBeTruthy();
    editor.props.onSourceChange('{"draft":1}');
    doc.visibilityState = 'hidden';
    events.visibilitychange!();
    expect(find(render(), (node) => node.type === WorkflowEditor)).toBeUndefined();
    doc.visibilityState = 'visible';
    events.visibilitychange!();
    expect(find(render(), (node) => node.type === WorkflowEditor)).toBeUndefined();
    await flush();
    editor = find(render(), (node) => node.type === WorkflowEditor);
    expect(editor.props.source).toBe('{"draft":1}');
    doc.visibilityState = 'hidden';
    events.visibilitychange!();
    render();
    fetcher.mockImplementation((url: string) =>
      Promise.resolve(
        response(
          url.endsWith('/session')
            ? { ...session, csrf: 'b'.repeat(43) }
            : {
                state: 'ready',
                servedAtMs: Date.now(),
                observedAtMs: Date.now(),
                expiresAtMs: Date.now() + 60000,
                repositories: [],
              },
        ),
      ),
    );
    doc.visibilityState = 'visible';
    events.visibilitychange!();
    await flush();
    expect(find(render(), (node) => node.type === WorkflowEditor).props.source).toBe('');
  });
  it('hides an expired snapshot and restores the draft after a fresh same-session refresh', async () => {
    const { fetcher } = setup();
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    let timer: () => void = () => {};
    window.setTimeout = ((fn: () => void) => {
      timer = fn;
      return 1;
    }) as typeof window.setTimeout;
    fetcher.mockImplementation((url: string) =>
      Promise.resolve(
        response(
          url.endsWith('/session')
            ? session
            : {
                state: 'ready',
                servedAtMs: now,
                observedAtMs: now,
                expiresAtMs: now + 60000,
                repositories: [],
              },
        ),
      ),
    );
    const driver = new Driver();
    const render = () => driver.render(TenantDashboard, { tenantId: tenant });
    render();
    await flush();
    find(render(), (node) => node.type === WorkflowEditor).props.onSourceChange('unsaved');
    now += 60000;
    timer();
    let tree = render();
    expect(find(tree, (node) => node.type === WorkflowEditor)).toBeUndefined();
    find(
      tree,
      (node) => node.type === 'button' && node.props.children === 'Refresh access',
    ).props.onClick();
    tree = render();
    expect(find(tree, (node) => node.type === WorkflowEditor)).toBeUndefined();
    await flush();
    expect(find(render(), (node) => node.type === WorkflowEditor).props.source).toBe('unsaved');
  });
  it.each(['unavailable', 'expired during confirmation'])(
    'recovers a hidden draft after refreshing a snapshot that was %s',
    async (state) => {
      const { doc, events, fetcher } = setup();
      const driver = new Driver();
      const render = () => driver.render(TenantDashboard, { tenantId: tenant });
      render();
      await flush();
      find(render(), (node) => node.type === WorkflowEditor).props.onSourceChange('unsaved');
      doc.visibilityState = 'hidden';
      events.visibilitychange!();
      render();
      let now = Date.now() + 301000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      fetcher
        .mockResolvedValueOnce(response(session))
        .mockResolvedValueOnce(
          response(
            state === 'unavailable'
              ? { state }
              : {
                  state: 'ready',
                  servedAtMs: now,
                  observedAtMs: now,
                  expiresAtMs: now + 1000,
                  repositories: [],
                },
          ),
        )
        .mockImplementationOnce(() => {
          now += 1000;
          return Promise.resolve(response(session));
        });
      doc.visibilityState = 'visible';
      events.visibilitychange!();
      await flush();
      const tree = render();
      expect(find(tree, (node) => node.type === WorkflowEditor)).toBeUndefined();
      find(
        tree,
        (node) => node.type === 'button' && node.props.children === 'Refresh access',
      ).props.onClick();
      expect(find(render(), (node) => node.type === WorkflowEditor)).toBeUndefined();
      await flush();
      expect(find(render(), (node) => node.type === WorkflowEditor).props.source).toBe('unsaved');
    },
  );
  it.each([false, true])(
    'rechecks peer drafts after Refresh access (credentials changed: %s)',
    async (changed) => {
      const { fetcher } = setup();
      const { channels } = mockChannels();
      const first = new Driver();
      const second = new Driver();
      const peer = () => first.render(TenantDashboard, { tenantId: tenant });
      const sender = () => second.render(TenantDashboard, { tenantId: tenant });
      peer();
      sender();
      await flush();
      find(peer(), (node) => node.type === WorkflowEditor).props.onSourceChange('private');
      const original = fetcher.getMockImplementation()!;
      let refreshed = false;
      let complete!: () => void;
      const pending = new Promise<void>((resolve) => {
        complete = resolve;
      });
      fetcher.mockImplementation(async (url: string) => {
        if (url.endsWith('/refresh')) await pending;
        if (changed && url.endsWith('/session') && refreshed)
          return response({ ...session, csrf: 'b'.repeat(43) });
        return original(url);
      });
      find(
        sender(),
        (node) => node.type === 'button' && node.props.children === 'Refresh access',
      ).props.onClick();
      expect(find(peer(), (node) => node.type === WorkflowEditor)).toBeUndefined();
      await flush();
      expect(find(peer(), (node) => node.type === WorkflowEditor)).toBeUndefined();
      channels[0].onmessage({ data: 'recheck' });
      await flush();
      expect(find(peer(), (node) => node.type === WorkflowEditor)).toBeUndefined();
      refreshed = true;
      complete();
      await flush();
      await flush();
      expect(!!find(sender(), (node) => node.type === WorkflowEditor)).toBe(!changed);
      expect(find(peer(), (node) => node.type === WorkflowEditor).props.source).toBe(
        changed ? '' : 'private',
      );
      fetcher.mockImplementation(original);
      channels[0].onmessage({ data: 'recheck' });
      await flush();
      expect(find(peer(), (node) => node.type === WorkflowEditor).props.source).toBe(
        changed ? '' : 'private',
      );
    },
  );
  it.each([false, true])(
    'hides a successful retry when a delayed peer POST invalidates access (another peer pending: %s)',
    async (anotherPending) => {
      const { fetcher } = setup();
      const { Channel } = mockChannels();
      const first = new Driver();
      const second = new Driver();
      const delayed = () => first.render(TenantDashboard, { tenantId: tenant });
      const retrying = () => second.render(TenantDashboard, { tenantId: tenant });
      delayed();
      retrying();
      await flush();

      const post = deferredResponse();
      fetcher.mockResolvedValueOnce(response(session)).mockReturnValueOnce(post.promise);
      find(delayed(), (node) => node.props?.children === 'Refresh access').props.onClick();
      await flush();
      expect(fetcher).toHaveBeenLastCalledWith(
        `/tenants/${tenant}/auth/repositories/refresh`,
        expect.objectContaining({ method: 'POST' }),
      );
      const peer = new Channel();
      if (anotherPending) peer.postMessage({ type: 'refresh-start', id: 'other' });
      expect(
        find(retrying(), (node) => node.props?.children === 'Access is unavailable'),
      ).toBeTruthy();
      find(retrying(), (node) => node.props?.children === 'Refresh access').props.onClick();
      await flush();
      expect(find(retrying(), (node) => node.props?.children === 'Your repositories')).toBeTruthy();

      const original = fetcher.getMockImplementation()!;
      fetcher
        .mockClear()
        .mockImplementation((url: string) =>
          url.endsWith('/repositories')
            ? Promise.resolve(response({ state: 'unavailable' }))
            : original(url),
        );
      post.resolve(response({ state: 'unavailable' }));
      await flush(); // The delayed POST confirms its session before broadcasting its finish.
      await flush();
      expect(
        find(retrying(), (node) => node.props?.children === 'Your repositories'),
      ).toBeUndefined();
      expect(
        find(delayed(), (node) => node.props?.children === 'Your repositories'),
      ).toBeUndefined();
      if (anotherPending) {
        expect(fetcher).not.toHaveBeenCalledWith(
          `/tenants/${tenant}/auth/repositories`,
          expect.anything(),
        );
        peer.postMessage({ type: 'refresh-finish', id: 'other' });
        await flush();
      }
      expect(fetcher).toHaveBeenCalledWith(
        `/tenants/${tenant}/auth/repositories`,
        expect.objectContaining({ method: 'GET' }),
      );
      expect(
        find(retrying(), (node) => node.props?.children === 'Access is unavailable'),
      ).toBeTruthy();
      expect(
        find(delayed(), (node) => node.props?.children === 'Access is unavailable'),
      ).toBeTruthy();
    },
  );
  it.each([false, true])(
    'invalidates a newly opened tab that missed the start (read pending: %s)',
    async (pending) => {
      const { fetcher } = setup();
      mockChannels();
      const first = new Driver();
      const second = new Driver();
      const sender = () => first.render(TenantDashboard, { tenantId: tenant });
      const late = () => second.render(TenantDashboard, { tenantId: tenant });
      sender();
      await flush();
      const post = deferredResponse();
      const read = deferredResponse();
      const original = fetcher.getMockImplementation()!;
      let invalidated = false;
      fetcher.mockImplementation((url: string) => {
        if (url.endsWith('/refresh')) return post.promise;
        if (url.endsWith('/repositories')) {
          if (invalidated) return Promise.resolve(response({ state: 'unavailable' }));
          if (pending) return read.promise.then((result) => result.clone());
        }
        return original(url);
      });
      find(sender(), (node) => node.props?.children === 'Refresh access').props.onClick();
      await flush();
      expect(fetcher).toHaveBeenLastCalledWith(
        expect.stringMatching(/refresh$/),
        expect.objectContaining({ method: 'POST' }),
      );
      late();
      await flush();
      expect(!!find(late(), (node) => node.type === WorkflowEditor)).toBe(!pending);
      invalidated = true;
      post.resolve(response({ state: 'unavailable' }));
      await flush();
      await flush();
      read.resolve(await original('/repositories'));
      await flush();
      expect(find(late(), (node) => node.props?.children === 'Access is unavailable')).toBeTruthy();
    },
  );

  it.each([false, true])(
    'resumes visibility checks after a missing finish and handles late invalidation (sender closed: %s)',
    async (closed) => {
      const { doc, events, fetcher } = setup();
      const { Channel } = mockChannels();
      const timers = new Map<number, () => void>();
      let next = 0;
      window.setTimeout = ((fn: () => void) => {
        timers.set(++next, fn);
        return next;
      }) as typeof window.setTimeout;
      window.clearTimeout = (id) => {
        if (typeof id === 'number') timers.delete(id);
      };
      const driver = new Driver();
      const render = () => driver.render(TenantDashboard, { tenantId: tenant });
      render();
      await flush();
      const peer = new Channel();
      peer.postMessage({ type: 'refresh-start', id: 'lost' });
      if (closed) peer.close();
      find(render(), (node) => node.props?.children === 'Refresh access').props.onClick();
      await flush();
      expect(find(render(), (node) => node.type === WorkflowEditor)).toBeTruthy();
      doc.visibilityState = 'hidden';
      events.visibilitychange!();
      render();
      for (const timer of [...timers.values()]) timer();
      fetcher.mockClear();
      doc.visibilityState = 'visible';
      events.visibilitychange!();
      await flush();
      expect(fetcher).toHaveBeenCalledWith(
        expect.stringMatching(/repositories$/),
        expect.objectContaining({ method: 'GET' }),
      );
      expect(find(render(), (node) => node.type === WorkflowEditor)).toBeTruthy();
      if (!closed) {
        fetcher
          .mockResolvedValueOnce(response(session))
          .mockResolvedValueOnce(response({ state: 'unavailable' }));
        peer.postMessage({ type: 'refresh-finish', id: 'lost' });
        await flush();
        expect(
          find(render(), (node) => node.props?.children === 'Access is unavailable'),
        ).toBeTruthy();
      }
    },
  );
  it('keeps a third visible tab closed when a cancelled refresh finishes during failed logout', async () => {
    const { fetcher } = setup();
    mockChannels();
    const tab = () => {
      const driver = new Driver();
      return () => driver.render(TenantDashboard, { tenantId: tenant });
    };
    const refreshing = tab();
    const signingOut = tab();
    const observer = tab();
    refreshing();
    signingOut();
    observer();
    await flush();
    expect(find(observer(), (node) => node.type === WorkflowEditor)).toBeTruthy();

    const refreshSession = deferredResponse();
    const logoutPost = deferredResponse();
    fetcher
      .mockClear()
      .mockReturnValueOnce(refreshSession.promise)
      .mockResolvedValueOnce(response(session))
      .mockReturnValueOnce(logoutPost.promise);
    find(refreshing(), (node) => node.props?.children === 'Refresh access').props.onClick();
    find(signingOut(), (node) => node.props?.children === 'Sign out').props.onClick();
    await flush();
    expect(fetcher).toHaveBeenLastCalledWith(
      `/tenants/${tenant}/auth/logout`,
      expect.objectContaining({ method: 'POST' }),
    );
    refreshSession.resolve(response(session));
    await flush();
    expect(
      find(observer(), (node) => node.props?.children === 'Access is unavailable'),
    ).toBeTruthy();
    logoutPost.resolve(response({}, 500));
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(find(observer(), (node) => node.type === WorkflowEditor)).toBeUndefined();
  });
  it('only rechecks once all distinct peer refreshes have finished', async () => {
    const { fetcher } = setup();
    const { Channel } = mockChannels();
    const driver = new Driver();
    const render = () => driver.render(TenantDashboard, { tenantId: tenant });
    render();
    await flush();
    fetcher.mockClear();
    const peer = new Channel();
    const observed = (id: string) => (id === 'old' ? [] : ['logout']);
    const start = (id: string) =>
      peer.postMessage({ type: 'refresh-start', id, observed: observed(id) });
    const finish = (id: string) =>
      peer.postMessage({ type: 'refresh-finish', id, observed: observed(id), outcome: 'ready' });
    start('old');
    peer.postMessage({ type: 'invalidate', id: 'logout' });
    start('one');
    start('two');
    finish('old');
    finish('one');
    finish('one');
    await flush();
    expect(fetcher).not.toHaveBeenCalled();
    finish('two');
    await flush();
    expect(find(render(), (node) => node.type === WorkflowEditor)).toBeTruthy();
    fetcher.mockClear();
    finish('two');
    await flush();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('finishes sign out when another tab completes a superseded refresh', async () => {
    const { fetcher } = setup();
    const { channels } = mockChannels();
    const first = new Driver();
    const second = new Driver();
    const refreshing = () => first.render(TenantDashboard, { tenantId: tenant });
    const signingOut = () => second.render(TenantDashboard, { tenantId: tenant });
    refreshing();
    signingOut();
    await flush();

    const refreshSession = deferredResponse();
    const logoutSession = deferredResponse();
    const logoutPost = deferredResponse();
    fetcher
      .mockClear()
      .mockReturnValueOnce(refreshSession.promise)
      .mockReturnValueOnce(logoutSession.promise);
    find(refreshing(), (node) => node.props?.children === 'Refresh access').props.onClick();
    expect(
      find(signingOut(), (node) => node.props?.children === 'Access is unavailable'),
    ).toBeTruthy();
    find(signingOut(), (node) => node.props?.children === 'Sign out').props.onClick();

    // The invalidated refresh still broadcasts its finish while logout awaits CSRF.
    refreshSession.resolve(response(session));
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockReturnValueOnce(logoutPost.promise);
    logoutSession.resolve(response(session));
    await flush();
    expect(fetcher).toHaveBeenLastCalledWith(
      `/tenants/${tenant}/auth/logout`,
      expect.objectContaining({ method: 'POST', headers: { 'x-ctr-csrf': session.csrf } }),
    );

    channels[0].postMessage({ type: 'refresh-start', id: 'peer' });
    channels[0].postMessage('recheck');
    channels[0].postMessage({ type: 'refresh-finish', id: 'peer' });
    await flush();
    logoutPost.resolve(response({}));
    await flush();
    channels[0].postMessage({ type: 'refresh-finish', id: 'unseen' });
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(
      find(signingOut(), (node) => node.props?.children === 'Sign in to continue'),
    ).toBeTruthy();
  });
  it('keeps a hidden draft pending when another tab broadcasts a recheck', async () => {
    const { doc, events } = setup();
    const { Channel } = mockChannels();
    const first = new Driver();
    const renderFirst = () => first.render(TenantDashboard, { tenantId: tenant });
    renderFirst();
    await flush();
    find(renderFirst(), (node) => node.type === WorkflowEditor).props.onSourceChange(
      'private draft',
    );
    doc.visibilityState = 'hidden';
    events.visibilitychange!();
    expect(find(renderFirst(), (node) => node.type === WorkflowEditor)).toBeUndefined();
    // A new tab's initial broadcast reaches the hidden dashboard.
    new Channel().postMessage('recheck');
    expect(find(renderFirst(), (node) => node.type === WorkflowEditor)).toBeUndefined();
    doc.visibilityState = 'visible';
    events.visibilitychange!();
    expect(find(renderFirst(), (node) => node.type === WorkflowEditor)).toBeUndefined();
    await flush();
    expect(find(renderFirst(), (node) => node.type === WorkflowEditor).props.source).toBe(
      'private draft',
    );
  });
  it('discards the draft on sign out and when access is lost', async () => {
    const { doc, events, fetcher } = setup();
    const dashboard = new Driver();
    const render = () => dashboard.render(TenantDashboard, { tenantId: tenant });
    render();
    await flush();
    let tree = render();
    find(tree, (node) => node.type === WorkflowEditor).props.onSourceChange('private');
    tree = render();
    find(
      tree,
      (node) => node.type === 'button' && node.props.children === 'Sign out',
    ).props.onClick();
    await flush();
    render();
    doc.visibilityState = 'hidden';
    events.visibilitychange!();
    render();
    doc.visibilityState = 'visible';
    events.visibilitychange!();
    await flush();
    expect(find(render(), (node) => node.type === WorkflowEditor).props.source).toBe('');
    find(render(), (node) => node.type === WorkflowEditor).props.onSourceChange('private again');
    doc.visibilityState = 'hidden';
    events.visibilitychange!();
    render();
    fetcher.mockResolvedValueOnce(response({}, 401));
    doc.visibilityState = 'visible';
    events.visibilitychange!();
    await flush();
    expect(find(render(), (node) => node.type === WorkflowEditor)).toBeUndefined();
    events.visibilitychange!();
    await flush();
    expect(find(render(), (node) => node.type === WorkflowEditor).props.source).toBe('');
  });
  it('ignores invalidation from an editor belonging to an earlier dashboard generation', async () => {
    const { doc, events } = setup();
    const dashboard = new Driver();
    const render = () => dashboard.render(TenantDashboard, { tenantId: tenant });
    render();
    await flush();
    const oldEditor = find(render(), (node) => node.type === WorkflowEditor);
    doc.visibilityState = 'hidden';
    events.visibilitychange!();
    render();
    doc.visibilityState = 'visible';
    events.visibilitychange!();
    await flush();
    expect(find(render(), (node) => node.type === WorkflowEditor)).toBeTruthy();
    oldEditor.props.onInvalid('unavailable');
    expect(find(render(), (node) => node.type === WorkflowEditor)).toBeTruthy();
  });
  it.each(['hidden', 'expired', 'draft replaced'])(
    'drops model diagnostics when interrupted during confirmation (%s)',
    async (state) => {
      const { fetcher, doc } = setup();
      const dashboard = new Driver();
      const render = () => dashboard.render(TenantDashboard, { tenantId: tenant });
      render();
      await flush();
      const source = JSON.stringify({
        nodes: [
          {
            id: 'review',
            type: 'model_turn',
            config: { provider: 'p', model: 'm', modelRevision: 'r' },
          },
        ],
      });
      find(render(), (node) => node.type === WorkflowEditor).props.onSourceChange(source);
      let props = find(render(), (node) => node.type === WorkflowEditor).props;
      const editor = new Driver();
      const confirmation = deferredResponse();
      fetcher
        .mockResolvedValueOnce(response(session))
        .mockResolvedValueOnce(
          response({
            graphValid: true,
            valid: false,
            complete: false,
            errors: [
              {
                code: 'model_turn_unavailable',
                path: ['nodes', '0', 'config'],
                message: 'Unavailable',
              },
            ],
          }),
        )
        .mockReturnValueOnce(confirmation.promise);
      find(editor.render(WorkflowEditor, props), (node) => node.type === 'button').props.onClick();
      await flush();
      expect(fetcher.mock.calls.at(-1)![0]).toBe(`/tenants/${tenant}/auth/session`);
      if (state === 'hidden') doc.visibilityState = 'hidden';
      else if (state === 'expired') props.identity.snapshot.deadline = 0;
      else {
        props.onSourceChange('{}');
        props = find(render(), (node) => node.type === WorkflowEditor).props;
        editor.render(WorkflowEditor, props);
      }
      confirmation.resolve(response(session));
      await flush();
      const tree = editor.render(WorkflowEditor, props);
      expect(find(tree, (node) => node.props?.children === 'Policy linter')).toBeUndefined();
      expect(
        find(tree, (node) => node.props?.['aria-label'] === 'Model selections'),
      ).toBeUndefined();
    },
  );
  it('keeps the dashboard open when only workflow validation is denied', async () => {
    const { fetcher } = setup();
    const dashboard = new Driver();
    const render = () => dashboard.render(TenantDashboard, { tenantId: tenant });
    render();
    await flush();
    find(render(), (node) => node.type === WorkflowEditor).props.onSourceChange('{}');
    const editor = new Driver();
    const props = find(render(), (node) => node.type === WorkflowEditor).props;
    const tree = editor.render(WorkflowEditor, props);
    fetcher.mockResolvedValueOnce(response(session)).mockResolvedValueOnce(response({}, 403));
    find(tree, (node) => node.type === 'button').props.onClick();
    await flush();
    expect(find(render(), (node) => node.type === WorkflowEditor)).toBeTruthy();
    expect(
      find(
        editor.render(WorkflowEditor, props),
        (node) =>
          node.type === 'p' &&
          node.props.children === 'Validation is unavailable or access has changed.',
      ),
    ).toBeTruthy();
  });
  it('hides the dashboard when a denied validation reveals a revoked session', async () => {
    const { fetcher } = setup();
    const dashboard = new Driver();
    const render = () => dashboard.render(TenantDashboard, { tenantId: tenant });
    render();
    await flush();
    find(render(), (node) => node.type === WorkflowEditor).props.onSourceChange('{}');
    const props = find(render(), (node) => node.type === WorkflowEditor).props;
    const editor = new Driver();
    const tree = editor.render(WorkflowEditor, props);
    fetcher
      .mockResolvedValueOnce(response(session))
      .mockResolvedValueOnce(response({}, 403))
      .mockResolvedValueOnce(response({}, 401));
    find(tree, (node) => node.type === 'button').props.onClick();
    await flush();
    expect(find(render(), (node) => node.type === WorkflowEditor)).toBeUndefined();
  });
  it('hides the dashboard when a current validation detects a changed session', async () => {
    const { fetcher } = setup();
    const dashboard = new Driver();
    const render = () => dashboard.render(TenantDashboard, { tenantId: tenant });
    render();
    await flush();
    const editor = find(render(), (node) => node.type === WorkflowEditor);
    editor.props.onSourceChange('{}');
    const props = find(render(), (node) => node.type === WorkflowEditor).props;
    const editorDriver = new Driver();
    const tree = editorDriver.render(WorkflowEditor, props);
    fetcher.mockResolvedValueOnce(response({}, 401));
    find(tree, (node) => node.type === 'button').props.onClick();
    await flush();
    expect(find(render(), (node) => node.type === WorkflowEditor)).toBeUndefined();
  });
});
