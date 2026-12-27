/** Caller attests that each complete inventory contains every relevant page. */
export type Observation<T> =
  Readonly<{ status: 'unavailable' }> | Readonly<{ status: 'complete'; items: readonly T[] }>;

export interface SessionScope {
  readonly tenantId: string;
  readonly repositoryId: string;
  readonly sessionKey: string;
}
export interface CommentRevision extends SessionScope {
  readonly commentId: string;
  readonly revision: string;
}
export interface SessionObservation extends SessionScope {
  readonly status: 'open' | 'completed';
  readonly comments: Observation<Readonly<{ commentId: string; revision: string }>>;
}
export interface SweepInput {
  readonly sessions: Observation<SessionObservation>;
  readonly processed: Observation<CommentRevision>;
  readonly queued: Observation<CommentRevision>;
}
export type SweepResult =
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{
      status: 'complete';
      candidates: readonly (CommentRevision & { readonly key: string })[];
    }>;

function parts(values: readonly string[]): string {
  if (values.some((value) => typeof value !== 'string' || value.trim().length === 0)) {
    throw new Error('Expected nonblank identity fields');
  }
  return JSON.stringify(values);
}

function sessionIdentity(scope: SessionScope): string {
  return parts([scope.tenantId, scope.repositoryId, scope.sessionKey]);
}

/** Use this same versioned identity for webhook and sweep admissions. */
export function commentRevisionKey(comment: CommentRevision): string {
  return parts([
    'planning-comment/v1',
    comment.tenantId,
    comment.repositoryId,
    comment.sessionKey,
    comment.commentId,
    comment.revision,
  ]);
}

/** Pure comparison only: callers must perform atomic admission and authorization. */
export function sweepPlanningSessions(input: SweepInput): SweepResult {
  const unavailable = { status: 'unavailable' } as const;
  if (
    input.sessions.status !== 'complete' ||
    input.processed.status !== 'complete' ||
    input.queued.status !== 'complete'
  )
    return unavailable;
  try {
    const known = new Set(
      [...input.processed.items, ...input.queued.items].map(commentRevisionKey),
    );
    const states = new Map<string, SessionObservation['status']>();
    const revisions = new Map<string, string>();
    const candidates = new Map<string, CommentRevision & { key: string }>();
    for (const session of input.sessions.items) {
      const sessionKey = sessionIdentity(session);
      if (session.status !== 'open' && session.status !== 'completed') return unavailable;
      const previous = states.get(sessionKey);
      if (previous && previous !== session.status) return unavailable;
      states.set(sessionKey, session.status);
      if (session.status === 'completed') continue;
      if (session.comments.status !== 'complete') return unavailable;
      for (const comment of session.comments.items) {
        const item: CommentRevision = {
          tenantId: session.tenantId,
          repositoryId: session.repositoryId,
          sessionKey: session.sessionKey,
          commentId: comment.commentId,
          revision: comment.revision,
        };
        const key = commentRevisionKey(item);
        const identity = parts([sessionKey, comment.commentId]);
        const previousRevision = revisions.get(identity);
        if (previousRevision !== undefined && previousRevision !== comment.revision)
          return unavailable;
        revisions.set(identity, comment.revision);
        if (!known.has(key)) candidates.set(key, { ...item, key });
      }
    }
    return {
      status: 'complete',
      candidates: [...candidates.values()].sort((a, b) =>
        a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
      ),
    };
  } catch {
    return unavailable;
  }
}
