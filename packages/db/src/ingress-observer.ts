/** Fixed labels only: never include identities, SQL, connection details, or errors. */
export interface IngressDatabaseEvent {
  readonly stage: 'tenant_checkout' | 'tenant_transaction' | 'metadata_checkout' | 'metadata_query';
  readonly outcome: 'ok' | 'unavailable';
  readonly durationMs: number;
}
export type IngressDatabaseObserver = (
  event: Readonly<IngressDatabaseEvent>,
) => void | PromiseLike<void>;

export function observeIngressDatabase(
  observer: IngressDatabaseObserver | undefined,
  stage: IngressDatabaseEvent['stage'],
  outcome: IngressDatabaseEvent['outcome'],
  started: number,
): void {
  if (!observer) return;
  const event = Object.freeze({
    stage,
    outcome,
    durationMs: Math.max(0, performance.now() - started),
  });
  queueMicrotask(() => {
    try {
      void Promise.resolve(observer(event)).catch(() => {});
    } catch {
      // Diagnostics never determine a database operation's result.
    }
  });
}
