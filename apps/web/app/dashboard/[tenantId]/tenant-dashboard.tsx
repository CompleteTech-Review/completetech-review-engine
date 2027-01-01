'use client';

import { UnavailableOverviewPanels } from '../../dashboard-preview/overview-panels';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  parseReviews,
  parseSession,
  parseSnapshot,
  remainingLifetime,
  uuid,
  type Review,
  type Snapshot,
} from './data';
import styles from './tenant-dashboard.module.css';
import WorkflowEditor from './workflow-editor';
import {
  createReviewRefresher,
  parseRetryAfter,
  RefreshBackoff,
  type ReviewRefresher,
} from './review-polling';

const peerWaitMs = 30_000;
// All expanded panels share one session check, so they share one "session unavailable" flag.
const SESSION_ERROR = 'session';
const MAX_REQUIRED_IDS = 256;
const CORRUPT_STORAGE_ID = 'storage-corrupt';

function failureStorageKey(tenantId: string, validTenant: boolean): string | null {
  if (!validTenant || typeof window === 'undefined' || window.location.protocol !== 'https:')
    return null;
  return `ctr-dashboard-failures:${tenantId}`;
}

function readStoredFailures(key: string | null): Set<string> {
  if (!key) return new Set();
  const storage = browserStorage();
  if (!storage) return new Set();
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return new Set();
  }
  if (raw === null) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      Array.isArray(parsed) &&
      parsed.every((item): item is string => typeof item === 'string' && item.length > 0)
    )
      return new Set(parsed.slice(-MAX_REQUIRED_IDS));
  } catch {
    // Malformed storage fails closed until a verified refresh or sign-out clears it.
  }
  return new Set([CORRUPT_STORAGE_ID]);
}

function writeStoredFailures(key: string | null, ids: ReadonlySet<string>) {
  if (!key) return;
  const storage = browserStorage();
  if (!storage) return;
  const next = [...ids].slice(-MAX_REQUIRED_IDS);
  try {
    if (next.length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(next));
  } catch {
    // Keep in-memory protection when browser storage cannot be written.
  }
}

function recordStoredFailure(key: string | null, id: string) {
  if (!key) return;
  const ids = readStoredFailures(key);
  ids.add(id);
  writeStoredFailures(key, ids);
}

function retireStoredFailures(key: string | null, observed: ReadonlySet<string>): Set<string> {
  const ids = readStoredFailures(key);
  if (!ids.size) return ids;
  let changed = false;
  for (const id of observed) {
    if (ids.delete(id)) changed = true;
  }
  if (changed) writeStoredFailures(key, ids);
  return ids;
}

function clearStoredFailures(key: string | null) {
  if (!key) return;
  const storage = browserStorage();
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors during sign-out cleanup.
  }
}

type View =
  | { state: 'loading' | 'signed-out' | 'unavailable' | 'insecure' }
  | {
      state: 'ready';
      generation: number;
      login: string;
      userId: string;
      csrf: string;
      snapshot: Snapshot;
    };

export default function TenantDashboard({ tenantId }: { tenantId: string }) {
  const [view, setView] = useState<View>({ state: 'loading' });
  const [, redrawDraft] = useState(0);
  const draft = useRef<{
    tenantId: string;
    userId: string;
    login: string;
    csrf: string;
    source: string;
  } | null>(null);
  const generation = useRef(0);
  const logoutGeneration = useRef<number | null>(null);
  const blocked = useRef(new Set<string>());
  const [recovering, setRecovering] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const recoveryActions = useRef<HTMLDivElement>(null);
  const recoveryButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusReturn = useRef<HTMLElement | null>(null);
  const recoveryOwnsFocus = useRef(false);
  const changes = useRef<BroadcastChannel | null>(null);
  // A peer can invalidate the display without cancelling a requested refresh.
  const pendingRefresh = useRef<number | null>(null);
  const access = useRef<'active' | 'invalidated' | 'signed-out'>('invalidated');
  const validTenant = uuid.test(tenantId);
  const base = `/tenants/${tenantId}/auth`;
  // Different senders can arrive out of order. Only the initiating tab knows
  // which failures and logout requests it had seen before starting a refresh.
  const required = useRef(new Set<string>());
  const retired = useRef(new Set<string>());
  const rememberRetired = useCallback((id: string) => {
    const history = retired.current;
    history.add(id);
    if (history.size > MAX_REQUIRED_IDS) history.delete(history.values().next().value!);
  }, []);
  const addRequired = useCallback((id: string) => {
    const currentRequired = required.current;
    currentRequired.add(id);
    if (currentRequired.size > MAX_REQUIRED_IDS)
      currentRequired.delete(currentRequired.values().next().value!);
  }, []);
  const allRequired = useCallback(() => {
    const combined = new Set(required.current);
    for (const id of readStoredFailures(failureStorageKey(tenantId, validTenant))) {
      combined.add(id);
    }
    return combined;
  }, [tenantId, validTenant]);
  const coversRequired = useCallback(
    (observed: ReadonlySet<string>) => [...allRequired()].every((id) => observed.has(id)),
    [allRequired],
  );
  const finishRefresh = useCallback(
    (id: string, outcome: unknown, observed?: ReadonlySet<string>) => {
      if (access.current === 'signed-out') return;
      const key = failureStorageKey(tenantId, validTenant);
      if (outcome === 'failed') {
        if (retired.current.has(id)) return;
        addRequired(id);
        recordStoredFailure(key, id);
      } else if (outcome === 'ready' && observed) {
        const remainingStored = retireStoredFailures(key, observed);
        for (const item of observed) {
          required.current.delete(item);
          rememberRetired(item);
        }
        if (!required.current.size && !remainingStored.size) access.current = 'active';
      }
    },
    [addRequired, rememberRetired, tenantId, validTenant],
  );
  // Local POSTs settle in finally. Peers may close without sending a finish.
  const localPosts = useRef(new Set<number>());
  const peers = useRef(new Map<string, { timer: number; observed: Set<string> }>());
  const settled = useRef(new Set<string>());
  const remember = useCallback((id: string) => {
    const history = settled.current;
    history.add(id);
    // Bound duplicate suppression for long-lived dashboards.
    if (history.size > 256) history.delete(history.values().next().value!);
  }, []);
  const invalidateAccess = useCallback(() => {
    access.current = 'invalidated';
    pendingRefresh.current = null;
    // Drop waits, not outstanding writes. A late finish can still invalidate
    // recovered access, just like a finish whose start we never received.
    for (const { timer } of peers.current.values()) window.clearTimeout(timer);
    peers.current.clear();
  }, []);
  const clear = useCallback(
    (state: 'loading' | 'signed-out' | 'unavailable' | 'insecure', preserveDraft = false) => {
      generation.current++;
      blocked.current.clear();
      setRecovering(false);
      const active = document.activeElement;
      if (active instanceof HTMLElement && panel.current?.contains(active)) {
        focusReturn.current = active;
        recoveryOwnsFocus.current = true;
      }
      if (state === 'signed-out') {
        invalidateAccess();
        required.current.clear();
        clearStoredFailures(failureStorageKey(tenantId, validTenant));
        access.current = 'signed-out';
      }
      if (state !== 'loading' && !preserveDraft) draft.current = null;
      if (panel.current) panel.current.style.visibility = 'hidden';
      setView({ state });
    },
    [invalidateAccess, tenantId, validTenant],
  );
  const setSessionError = useCallback((repositoryId: string, failed: boolean) => {
    if (failed) blocked.current.add(repositoryId);
    else blocked.current.delete(repositoryId);
    if (panel.current) panel.current.style.visibility = blocked.current.size ? 'hidden' : 'visible';
    setRecovering(blocked.current.size > 0);
  }, []);
  useLayoutEffect(() => {
    const active = document.activeElement;
    const actions = recoveryActions.current;
    if (recovering) {
      if (active instanceof HTMLElement && panel.current?.contains(active)) {
        focusReturn.current = active;
        recoveryOwnsFocus.current = true;
        recoveryButton.current?.focus();
      }
      return;
    }
    if (view.state === 'loading') return;
    if (!recoveryOwnsFocus.current) return;
    if (
      active !== document.body &&
      active !== document.documentElement &&
      !(active instanceof HTMLElement && actions?.contains(active))
    )
      return;
    const target = focusReturn.current?.isConnected
      ? focusReturn.current
      : panel.current?.querySelector<HTMLElement>('button:not(:disabled)');
    if (
      target?.isConnected &&
      panel.current?.contains(target) &&
      panel.current.getAttribute('aria-hidden') === 'false' &&
      panel.current.style.visibility !== 'hidden'
    ) {
      target.focus();
    } else {
      heading.current?.focus();
    }
    recoveryOwnsFocus.current = false;
    focusReturn.current = null;
  }, [recovering, view.state]);
  useEffect(() => {
    const trackFocus = (event: FocusEvent) => {
      if (
        recoveryOwnsFocus.current &&
        event.target instanceof HTMLElement &&
        event.target !== document.body &&
        event.target !== document.documentElement &&
        !recoveryActions.current?.contains(event.target)
      ) {
        recoveryOwnsFocus.current = false;
      }
    };
    document.addEventListener('focusin', trackFocus);
    return () => document.removeEventListener('focusin', trackFocus);
  }, []);
  const load = useCallback(
    async function loadAccess(refresh = false, csrf?: string): Promise<void> {
      // A retry can bypass a closed peer, but a delayed POST can still replace its snapshot.
      if (
        !refresh &&
        (pendingRefresh.current !== null || peers.current.size || localPosts.current.size)
      )
        return clear('unavailable', true);
      if (!allRequired().size) access.current = 'active';
      clear('loading');
      const current = generation.current;
      const active = () => current === generation.current && document.visibilityState === 'visible';
      if (!validTenant || window.location.protocol !== 'https:') {
        if (active()) {
          draft.current = null;
          setView({ state: 'insecure' });
        }
        return;
      }
      const getSession = async () => {
        const response = await fetch(`${base}/session`, {
          cache: 'no-store',
          credentials: 'same-origin',
          redirect: 'error',
        });
        if (response.status === 401 || response.status === 403) return 'signed-out' as const;
        if (!response.ok) throw new Error('session unavailable');
        const session = parseSession(await response.json(), tenantId);
        if (!session) throw new Error('invalid session');
        return session;
      };
      const observed = allRequired();
      const channel = refresh ? changes.current : null;
      const id = refresh ? crypto.randomUUID() : undefined;
      let outcome: 'failed' | 'completed' | 'ready' | 'cancelled' = 'failed';
      if (refresh) pendingRefresh.current = current;
      channel?.postMessage({ type: 'refresh-start', id, observed: [...observed] });
      try {
        const session = await getSession();
        if (
          refresh
            ? pendingRefresh.current !== current || document.visibilityState !== 'visible'
            : !active()
        ) {
          if (refresh) outcome = 'cancelled';
          return;
        }
        if (session === 'signed-out') {
          clear('signed-out');
          return;
        }
        // Session checks can still discover sign-out after a network failure.
        if (!refresh && allRequired().size) return clear('unavailable', true);
        if (refresh && csrf !== undefined && csrf !== session.csrf)
          throw new Error('session changed');
        if (refresh) {
          pendingRefresh.current = null;
          localPosts.current.add(current);
        }
        const requestStart = performance.now();
        const wallStart = Date.now();
        const response = await fetch(`${base}/repositories${refresh ? '/refresh' : ''}`, {
          method: refresh ? 'POST' : 'GET',
          cache: 'no-store',
          credentials: 'same-origin',
          redirect: 'error',
          ...(refresh ? { headers: { 'x-ctr-csrf': session.csrf } } : {}),
        });
        if (!response.ok) throw new Error('repositories unavailable');
        const snapshot = parseSnapshot(await response.json(), requestStart, wallStart);
        const confirmed = await getSession();
        outcome = 'completed';
        if (
          confirmed === 'signed-out' ||
          confirmed.csrf !== session.csrf ||
          confirmed.user.id !== session.user.id ||
          confirmed.user.login !== session.user.login
        )
          throw new Error('session changed');
        const fresh = snapshot && remainingLifetime(snapshot) > 0 && coversRequired(observed);
        if (fresh) outcome = 'ready';
        if (!active()) return;
        if (
          draft.current &&
          (draft.current.tenantId !== tenantId ||
            draft.current.userId !== confirmed.user.id ||
            draft.current.login !== confirmed.user.login ||
            draft.current.csrf !== confirmed.csrf)
        )
          draft.current = null;
        if (!fresh) {
          setView({ state: 'unavailable' });
          return;
        }
        setView({
          state: 'ready',
          generation: current,
          login: confirmed.user.login,
          userId: confirmed.user.id,
          csrf: confirmed.csrf,
          snapshot,
        });
      } catch {
        if (active()) {
          draft.current = null;
          setView({ state: 'unavailable' });
        }
      } finally {
        const posted = refresh && localPosts.current.delete(current);
        const pending = pendingRefresh.current === current;
        if (pending) pendingRefresh.current = null;
        if (refresh && !posted && !pending) outcome = 'cancelled';
        if (id) finishRefresh(id, outcome, observed);
        if (channel && channel === changes.current)
          channel.postMessage({ type: 'refresh-finish', id, outcome, observed: [...observed] });
        // BroadcastChannel never echoes our own finish. Superseded POSTs may
        // have changed access after a retry, just like delayed peer POSTs.
        if (
          (posted || pending) &&
          access.current === 'active' &&
          current !== generation.current &&
          document.visibilityState === 'visible'
        )
          void loadAccess();
      }
    },
    [allRequired, base, clear, coversRequired, finishRefresh, tenantId, validTenant],
  );

  useEffect(() => {
    const recheck = () => {
      if (document.visibilityState === 'visible') void load();
      else clear('loading');
    };
    // The host-only session can change in a second tab. Send no account data.
    if (validTenant && window.location.protocol === 'https:' && 'BroadcastChannel' in window) {
      const channel = new BroadcastChannel('ctr-dashboard-session');
      channel.onmessage = (event) => {
        // Track peer refreshes without letting an access check supersede sign-out.
        const signingOut = logoutGeneration.current === generation.current;
        const message = event.data;
        if (message?.type === 'refresh-start' && typeof message.id === 'string') {
          const { id } = message;
          if (signingOut || access.current === 'signed-out') return;
          if (peers.current.has(id) || settled.current.has(id)) return;
          const observed = new Set<string>(Array.isArray(message.observed) ? message.observed : []);
          const timer = window.setTimeout(() => {
            // Expiry releases the wait but a late finish must still invalidate access.
            if (
              peers.current.delete(id) &&
              access.current === 'active' &&
              !peers.current.size &&
              !localPosts.current.size
            )
              recheck();
          }, peerWaitMs);
          peers.current.set(id, { timer, observed });
          clear('unavailable', true);
        } else if (message?.type === 'refresh-finish' && typeof message.id === 'string') {
          const { id } = message;
          if (settled.current.has(id)) return;
          remember(id);
          const peer = peers.current.get(id);
          window.clearTimeout(peer?.timer);
          peers.current.delete(id);
          // A failed request may never have reached the server. An ordinary
          // GET could still return the old observation.
          finishRefresh(id, message.outcome, peer?.observed);
          // This tab may have opened after the start and read the old snapshot.
          if (!signingOut && access.current === 'active') recheck();
        } else if (message === 'recheck') {
          if (!signingOut) recheck();
        } else {
          invalidateAccess();
          addRequired(
            message?.type === 'invalidate' && typeof message.id === 'string'
              ? message.id
              : crypto.randomUUID(),
          );
          clear('unavailable');
        }
      };
      changes.current = channel;
      // A freshly opened dashboard may be the return from a completed OAuth flow.
      channel.postMessage('recheck');
    }
    void load();
    const hide = () => clear('loading');
    const show = (event: PageTransitionEvent) => {
      if (event.persisted && document.visibilityState === 'visible') recheck();
    };
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      hide();
      invalidateAccess();
      changes.current?.close();
      changes.current = null;
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
    };
  }, [addRequired, invalidateAccess, clear, finishRefresh, load, remember, validTenant]);
  useEffect(() => {
    if (view.state !== 'ready') return;
    const current = view.generation;
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      if (current !== generation.current) return;
      const remaining = remainingLifetime(view.snapshot);
      if (!remaining || document.visibilityState !== 'visible') {
        clear(document.visibilityState === 'visible' ? 'unavailable' : 'loading', true);
        return;
      }
      if (panel.current)
        panel.current.style.visibility = blocked.current.size ? 'hidden' : 'visible';
      // Waking a visible device need not trigger a page lifecycle event.
      timer = window.setTimeout(check, Math.min(remaining, 1000));
    };
    check();
    window.addEventListener('focus', check);
    document.addEventListener('resume', check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('resume', check);
    };
  }, [view, clear]);
  const broadcastInvalidation = (persist = false) => {
    const id = crypto.randomUUID();
    addRequired(id);
    if (persist) recordStoredFailure(failureStorageKey(tenantId, validTenant), id);
    changes.current?.postMessage({ type: 'invalidate', id });
  };
  const logout = async () => {
    invalidateAccess();
    draft.current = null;
    clear('loading');
    const current = generation.current;
    logoutGeneration.current = current;
    try {
      broadcastInvalidation(true);
      const sessionResponse = await fetch(`${base}/session`, {
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
      });
      if (sessionResponse.status === 401 || sessionResponse.status === 403) {
        clearStoredFailures(failureStorageKey(tenantId, validTenant));
        if (current === generation.current) clear('signed-out');
        return;
      }
      if (!sessionResponse.ok) throw new Error('session unavailable');
      const session = parseSession(await sessionResponse.json(), tenantId);
      if (!session || current !== generation.current || document.visibilityState !== 'visible')
        throw new Error('session changed');
      const response = await fetch(`${base}/logout`, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
        headers: { 'x-ctr-csrf': session.csrf },
      });
      if (!response.ok) throw new Error('logout failed');
      clearStoredFailures(failureStorageKey(tenantId, validTenant));
      broadcastInvalidation(false);
      if (current === generation.current) clear('signed-out');
    } catch {
      if (current === generation.current) setView({ state: 'unavailable' });
    } finally {
      if (logoutGeneration.current === current) logoutGeneration.current = null;
    }
  };
  const viewGeneration = generation.current;
  return (
    <main className={styles.shell}>
      <header className={styles.header}>
        <a className={styles.brand} href="/">
          CompleteTech <span>Review</span>
        </a>
        <span className={styles.label}>Workspace</span>
      </header>
      <section className={styles.intro}>
        <h1 ref={heading} tabIndex={-1}>
          Repository access
        </h1>
        <p>Access is checked with GitHub at sign-in and when you refresh.</p>
      </section>
      <section className={styles.card} aria-label="Repository access" aria-live="polite">
        {view.state === 'loading' && <p>Checking your access…</p>}
        {view.state === 'insecure' && (
          <p>This dashboard requires a valid workspace address and a secure HTTPS connection.</p>
        )}
        {view.state === 'signed-out' && (
          <>
            <h2>Sign in to continue</h2>
            <p>Your organization manages access to this workspace.</p>
            <form
              method="post"
              encType="text/plain"
              action={`${base}/login?destination=dashboard`}
              onSubmit={() => broadcastInvalidation(false)}
            >
              <button type="submit">Sign in with GitHub</button>
            </form>
          </>
        )}
        {view.state === 'unavailable' && (
          <>
            <h2>Access is unavailable</h2>
            <p>We couldn’t verify your current access. Please try again.</p>
            <div className={styles.actions} ref={recoveryActions}>
              <button ref={recoveryButton} type="button" onClick={() => void load(true)}>
                Refresh access
              </button>
              <button className={styles.secondary} type="button" onClick={() => void logout()}>
                Sign out
              </button>
            </div>
          </>
        )}
        {view.state === 'ready' && recovering && (
          <>
            <p>Access is unavailable. Retrying automatically.</p>
            <div className={styles.actions} ref={recoveryActions}>
              <button ref={recoveryButton} type="button" onClick={() => void load(true, view.csrf)}>
                Refresh access
              </button>
              <button className={styles.secondary} type="button" onClick={() => void logout()}>
                Sign out
              </button>
            </div>
          </>
        )}
        {view.state === 'ready' && (
          <div
            aria-hidden={recovering}
            ref={panel}
            style={{ visibility: recovering ? 'hidden' : 'visible' }}
          >
            <div className={styles.cardHeader}>
              <div>
                <p className={styles.eyebrow}>SIGNED IN AS {view.login}</p>
                <h2>Your repositories</h2>
                <p>
                  Access expires at{' '}
                  <time dateTime={new Date(view.snapshot.expiresAtMs).toISOString()}>
                    {new Date(view.snapshot.expiresAtMs).toLocaleTimeString()}
                  </time>
                  .
                </p>
              </div>
              <div className={styles.actions}>
                <button type="button" onClick={() => void load(true, view.csrf)}>
                  Refresh access
                </button>
                <button className={styles.secondary} type="button" onClick={() => void logout()}>
                  Sign out
                </button>
              </div>
            </div>
            <UnavailableOverviewPanels />
            <WorkflowEditor
              tenantId={tenantId}
              identity={view}
              source={
                draft.current?.tenantId === tenantId &&
                draft.current.userId === view.userId &&
                draft.current.login === view.login &&
                draft.current.csrf === view.csrf
                  ? draft.current.source
                  : ''
              }
              onSourceChange={(source) => {
                draft.current = {
                  tenantId,
                  userId: view.userId,
                  login: view.login,
                  csrf: view.csrf,
                  source,
                };
                redrawDraft((value) => value + 1);
              }}
              onInvalid={(state) => {
                if (generation.current === viewGeneration) clear(state);
              }}
            />
            {view.snapshot.repositories.length === 0 ? (
              <p className={styles.empty}>
                No repositories are currently available to your account.
              </p>
            ) : (
              <RepositoryList
                key={view.generation}
                generation={generation}
                tenantId={tenantId}
                repositories={view.snapshot.repositories}
                identity={view}
                onInvalid={clear}
                onSessionError={setSessionError}
              />
            )}
          </div>
        )}
      </section>
    </main>
  );
}

type Identity = Extract<View, { state: 'ready' }>;
type Access = { refresher: ReviewRefresher; invalidate: () => void };

function RepositoryList({
  generation,
  tenantId,
  repositories,
  identity,
  onInvalid,
  onSessionError,
}: {
  tenantId: string;
  repositories: Snapshot['repositories'];
  generation: { readonly current: number };
  identity: Identity;
  onInvalid: (state: 'unavailable') => void;
  onSessionError: (repositoryId: string, failed: boolean) => void;
}) {
  const [access, setAccess] = useState<Access | null>(null);
  useEffect(() => {
    let active = true;
    const valid = () =>
      active &&
      identity.generation === generation.current &&
      document.visibilityState === 'visible' &&
      remainingLifetime(identity.snapshot) > 0;
    const invalidate = () => {
      if (!valid()) return;
      // React may defer cleanup until after the next request or recovery callback.
      refresher.stop();
      onInvalid('unavailable');
    };
    const checkSession = async (signal: AbortSignal) => {
      const unavailable = (retryAfter?: number) => {
        if (!signal.aborted && valid()) onSessionError(SESSION_ERROR, true);
        return new RefreshBackoff(retryAfter);
      };
      let response: Response;
      let body: unknown;
      try {
        ({ response, body } = await fetchRefreshJson(`/tenants/${tenantId}/auth/session`, signal));
      } catch (error) {
        if (signal.aborted) throw error;
        throw unavailable();
      }
      if (response.status === 401 || response.status === 403) {
        invalidate();
        throw new Error('session denied');
      }
      if (!response.ok) throw unavailable(parseRetryAfter(response.headers.get('retry-after')));
      const parsed = parseSession(body, tenantId);
      if (
        !parsed ||
        parsed.user.id !== identity.userId ||
        parsed.user.login !== identity.login ||
        parsed.csrf !== identity.csrf ||
        !valid()
      ) {
        invalidate();
        throw new Error('session changed');
      }
    };
    const refresher = createReviewRefresher({
      tenantId,
      checkSession,
      valid,
      recovered: () => {
        if (valid()) onSessionError(SESSION_ERROR, false);
      },
      storage: browserStorage(),
    });
    setAccess({ refresher, invalidate });
    return () => {
      active = false;
      refresher.stop();
    };
  }, [tenantId, identity, generation, onInvalid, onSessionError]);
  return (
    <ul className={styles.repos}>
      {repositories.map((repo) => (
        <li key={repo.repositoryId}>
          <span aria-hidden="true">◇</span> {repo.fullName}
          <RepositoryReviews
            tenantId={tenantId}
            repositoryId={repo.repositoryId}
            repositoryName={repo.fullName}
            access={access}
          />
        </li>
      ))}
    </ul>
  );
}

// Five sequential requests (two session checks and three reviews) fit in the 60s lease.
const REFRESH_REQUEST_TIMEOUT_MS = 10_000;

async function fetchRefreshJson(url: string, parent: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const { signal } = controller;
  // Release the Web Lock even if a pending body read ignores cancellation.
  const cancelled = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new RefreshBackoff()), { once: true });
  });
  const read = async () => {
    const response = await fetch(url, {
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal,
    });
    const body: unknown = response.ok ? await response.json() : undefined;
    return { response, body };
  };
  if (parent.aborted) throw new RefreshBackoff();
  parent.addEventListener('abort', abort);
  const timer = setTimeout(abort, REFRESH_REQUEST_TIMEOUT_MS);
  try {
    return await Promise.race([read(), cancelled]);
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', abort);
  }
}

function browserStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function RepositoryReviews({
  tenantId,
  repositoryId,
  repositoryName,
  access,
}: {
  tenantId: string;
  repositoryId: string;
  repositoryName: string;
  access: Access | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState<Review[] | 'loading' | 'unavailable'>('loading');
  useEffect(() => {
    if (!expanded || !access) return;
    let active = true;
    const remove = access.refresher.add(repositoryId, {
      async load(signal) {
        let response: Response;
        let body: unknown;
        try {
          ({ response, body } = await fetchRefreshJson(
            `/tenants/${tenantId}/repositories/${repositoryId}/reviews`,
            signal,
          ));
        } catch (error) {
          if (signal.aborted) throw error;
          if (error instanceof SyntaxError) throw new Error('invalid reviews', { cause: error });
          throw new RefreshBackoff();
        }
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) access.invalidate();
          if (response.status === 429 || response.status === 503)
            throw new RefreshBackoff(parseRetryAfter(response.headers.get('retry-after')));
          throw new Error('reviews unavailable');
        }
        const reviews = parseReviews(body);
        if (!reviews) throw new Error('invalid reviews');
        return () => {
          if (active) setResult(reviews);
        };
      },
      fail() {
        if (active) setResult('unavailable');
      },
    });
    return () => {
      active = false;
      remove();
    };
  }, [expanded, access, tenantId, repositoryId]);
  const toggle = () => {
    setResult('loading');
    setExpanded((previous) => !previous);
  };
  return (
    <div className={styles.reviewArea}>
      <button className={styles.secondary} type="button" aria-expanded={expanded} onClick={toggle}>
        {expanded ? 'Hide reviews' : 'Show reviews'}
        <span className={styles.srOnly}> for {repositoryName}</span>
      </button>
      {expanded && (
        <div aria-live="polite">
          {result === 'loading' ? (
            <p>Loading reviews…</p>
          ) : result === 'unavailable' ? (
            <p>Reviews are unavailable. Retrying automatically.</p>
          ) : result.length === 0 ? (
            <p>No reviews available.</p>
          ) : (
            <ul className={styles.reviews}>
              {result.map((review) => (
                <li key={review.id}>
                  <strong>Review {review.headSha.slice(0, 12)}</strong> · {review.status}
                  {review.decision !== null && ` · ${review.decision}`}
                  {review.routing ? (
                    <dl>
                      <dt>Routing table</dt>
                      <dd>{review.routing.tableVersion}</dd>
                      {review.routing.policy && (
                        <>
                          <dt>Policy</dt>
                          <dd>{review.routing.policy}</dd>
                        </>
                      )}
                      <dt>Selected agents</dt>
                      <dd>{review.routing.selectedAgents.join(', ') || 'None'}</dd>
                      <dt>Mandatory agents</dt>
                      <dd>{review.routing.mandatoryAgents.join(', ') || 'None'}</dd>
                      <dt>Depth</dt>
                      <dd>{review.routing.depth}</dd>
                      {review.routing.tiers && (
                        <>
                          <dt>Tiers</dt>
                          <dd>
                            {Object.entries(review.routing.tiers)
                              .map(([agent, tier]) => `${agent}: ${tier}`)
                              .join(', ') || 'None'}
                          </dd>
                        </>
                      )}
                      {review.routing.risk && (
                        <>
                          <dt>Risk</dt>
                          <dd>{review.routing.risk}</dd>
                        </>
                      )}
                      {review.routing.fusionGroups && (
                        <>
                          <dt>Fusion groups</dt>
                          <dd>
                            {review.routing.fusionGroups
                              .map((group) => group.join(', '))
                              .join(' · ') || 'None'}
                          </dd>
                        </>
                      )}
                      {review.routing.justification && (
                        <>
                          <dt>Justification</dt>
                          <dd>{review.routing.justification}</dd>
                        </>
                      )}
                    </dl>
                  ) : review.routing === null ? (
                    <p>No routing details recorded.</p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
