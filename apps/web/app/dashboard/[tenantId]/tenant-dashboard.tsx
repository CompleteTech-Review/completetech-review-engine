'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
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

type View =
  | { state: 'loading' | 'signed-out' | 'unavailable' | 'insecure' }
  | {
      state: 'ready';
      login: string;
      userId: string;
      csrf: string;
      snapshot: Snapshot;
    };

export default function TenantDashboard({ tenantId }: { tenantId: string }) {
  const [view, setView] = useState<View>({ state: 'loading' });
  const generation = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  const changes = useRef<BroadcastChannel | null>(null);
  const validTenant = uuid.test(tenantId);
  const base = `/tenants/${tenantId}/auth`;
  const clear = useCallback((state: 'loading' | 'signed-out' | 'unavailable' | 'insecure') => {
    generation.current++;
    if (panel.current) panel.current.style.visibility = 'hidden';
    setView({ state });
  }, []);
  const load = useCallback(
    async (refresh = false, csrf?: string) => {
      clear('loading');
      if (refresh) changes.current?.postMessage('invalidate');
      const current = generation.current;
      const active = () => current === generation.current && document.visibilityState === 'visible';
      if (!validTenant || window.location.protocol !== 'https:') {
        if (active()) setView({ state: 'insecure' });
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
      try {
        const session = await getSession();
        if (!active()) return;
        if (session === 'signed-out') {
          setView({ state: 'signed-out' });
          return;
        }
        if (refresh && csrf !== undefined && csrf !== session.csrf)
          throw new Error('session changed');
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
        if (!snapshot) throw new Error('invalid snapshot');
        const confirmed = await getSession();
        if (!active()) return;
        if (
          confirmed === 'signed-out' ||
          confirmed.csrf !== session.csrf ||
          confirmed.user.id !== session.user.id ||
          confirmed.user.login !== session.user.login ||
          remainingLifetime(snapshot) === 0
        )
          throw new Error('session or snapshot changed');
        setView({
          state: 'ready',
          login: confirmed.user.login,
          userId: confirmed.user.id,
          csrf: confirmed.csrf,
          snapshot,
        });
      } catch {
        if (active()) setView({ state: 'unavailable' });
      } finally {
        if (refresh) changes.current?.postMessage('invalidate');
      }
    },
    [base, clear, tenantId, validTenant],
  );

  useEffect(() => {
    // The host-only session can change in a second tab. Send no account data.
    if (validTenant && window.location.protocol === 'https:' && 'BroadcastChannel' in window) {
      const channel = new BroadcastChannel('ctr-dashboard-session');
      channel.onmessage = (event) => {
        if (event.data === 'recheck' && document.visibilityState === 'visible') void load();
        else clear('unavailable');
      };
      changes.current = channel;
      // A freshly opened dashboard may be the return from a completed OAuth flow.
      channel.postMessage('recheck');
    }
    void load();
    const hide = () => clear('loading');
    const visibility = () => {
      if (document.visibilityState === 'visible') void load();
      else hide();
    };
    const show = (event: PageTransitionEvent) => {
      if (event.persisted && document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      hide();
      changes.current?.close();
      changes.current = null;
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
    };
  }, [clear, load, validTenant]);
  useEffect(() => {
    if (view.state !== 'ready') return;
    const current = generation.current;
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      if (current !== generation.current) return;
      const remaining = remainingLifetime(view.snapshot);
      if (!remaining || document.visibilityState !== 'visible') {
        clear('unavailable');
        return;
      }
      if (panel.current) panel.current.style.visibility = 'visible';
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
  const logout = async () => {
    clear('loading');
    changes.current?.postMessage('invalidate');
    const current = generation.current;
    try {
      const sessionResponse = await fetch(`${base}/session`, {
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
      });
      if (sessionResponse.status === 401 || sessionResponse.status === 403) {
        if (current === generation.current) setView({ state: 'signed-out' });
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
      changes.current?.postMessage('invalidate');
      if (current === generation.current) setView({ state: 'signed-out' });
    } catch {
      if (current === generation.current) setView({ state: 'unavailable' });
    }
  };
  return (
    <main className={styles.shell}>
      <header className={styles.header}>
        <a className={styles.brand} href="/">
          CompleteTech <span>Review</span>
        </a>
        <span className={styles.label}>Workspace</span>
      </header>
      <section className={styles.intro}>
        <h1>Repository access</h1>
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
              onSubmit={() => changes.current?.postMessage('invalidate')}
            >
              <button type="submit">Sign in with GitHub</button>
            </form>
          </>
        )}
        {view.state === 'unavailable' && (
          <>
            <h2>Access is unavailable</h2>
            <p>We couldn’t verify your current access. Please try again.</p>
            <div className={styles.actions}>
              <button type="button" onClick={() => void load(true)}>
                Refresh access
              </button>
              <button className={styles.secondary} type="button" onClick={() => void logout()}>
                Sign out
              </button>
            </div>
          </>
        )}
        {view.state === 'ready' && (
          <div ref={panel} style={{ visibility: 'hidden' }}>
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
            <WorkflowEditor tenantId={tenantId} identity={view} />
            {view.snapshot.repositories.length === 0 ? (
              <p className={styles.empty}>
                No repositories are currently available to your account.
              </p>
            ) : (
              <ul className={styles.repos}>
                {view.snapshot.repositories.map((repo) => (
                  <li key={repo.repositoryId}>
                    <span aria-hidden="true">◇</span> {repo.fullName}
                    <RepositoryReviews
                      tenantId={tenantId}
                      repositoryId={repo.repositoryId}
                      repositoryName={repo.fullName}
                      identity={view}
                      onInvalid={clear}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
    </main>
  );
}

function RepositoryReviews({
  tenantId,
  repositoryId,
  repositoryName,
  identity,
  onInvalid,
}: {
  tenantId: string;
  repositoryId: string;
  repositoryName: string;
  onInvalid: (state: 'unavailable') => void;
  identity: { userId: string; login: string; csrf: string; snapshot: Snapshot };
}) {
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState<Review[] | 'loading' | 'unavailable'>('loading');
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    let active = true;
    const valid = () =>
      active &&
      !controller.signal.aborted &&
      document.visibilityState === 'visible' &&
      remainingLifetime(identity.snapshot) > 0;
    const options = {
      cache: 'no-store' as const,
      credentials: 'same-origin' as const,
      redirect: 'error' as const,
      signal: controller.signal,
    };
    const session = async () => {
      const response = await fetch(`/tenants/${tenantId}/auth/session`, options);
      if (!response.ok) {
        if (valid()) onInvalid('unavailable');
        throw new Error('session unavailable');
      }
      const parsed = parseSession(await response.json(), tenantId);
      if (
        !parsed ||
        parsed.user.id !== identity.userId ||
        parsed.user.login !== identity.login ||
        parsed.csrf !== identity.csrf ||
        !valid()
      ) {
        if (valid()) onInvalid('unavailable');
        throw new Error('session changed');
      }
    };
    void (async () => {
      try {
        await session();
        if (!valid()) return;
        const response = await fetch(
          `/tenants/${tenantId}/repositories/${repositoryId}/reviews`,
          options,
        );
        if (!response.ok) {
          if ((response.status === 401 || response.status === 403) && valid())
            onInvalid('unavailable');
          throw new Error('reviews unavailable');
        }
        const reviews = parseReviews(await response.json());
        if (!reviews || !valid()) throw new Error('invalid reviews');
        await session();
        if (valid()) setResult(reviews);
      } catch {
        if (valid()) setResult('unavailable');
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [expanded, tenantId, repositoryId, identity, onInvalid]);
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
            <p>Reviews are unavailable. Hide and show reviews to try again.</p>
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
