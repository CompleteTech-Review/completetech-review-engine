import { randomUUID } from 'node:crypto';
import type {
  LifecycleControlBinding,
  LifecycleControlObservation,
  LifecycleControlResult,
} from '@ctr/db';
import type { InstallationConfiguration } from './configuration.js';

export class InstallationReconciliationError extends Error {
  constructor(readonly reason: 'configuration' | 'cancelled' | 'timeout' | 'unavailable') {
    super(`Installation reconciliation ${reason}`);
    this.name = 'InstallationReconciliationError';
  }
}

/** These ports are trusted server capabilities, never request-supplied configuration. */
export interface InstallationControl {
  read(signal?: AbortSignal): Promise<LifecycleControlBinding>;
  apply(
    input: {
      deliveryId: string;
      expectedRevision: string;
      expectedBinding: LifecycleControlBinding;
      observation: LifecycleControlObservation;
    },
    signal?: AbortSignal,
  ): Promise<LifecycleControlResult>;
}

export type InstallationAcquisition = (
  binding: LifecycleControlBinding,
  signal: AbortSignal,
) => Promise<LifecycleControlObservation>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Reconcile only the binding returned by the scoped control login. The caller
 * cannot select a tenant, organization or installation through this interface.
 * Completion means the database capability confirmed its commit, not merely
 * that acquisition or a mutation callback returned.
 */
export async function reconcileInstallation(
  control: InstallationControl,
  acquire: InstallationAcquisition,
  configuration: Pick<InstallationConfiguration, 'app'>,
  input: { deliveryId: string },
  signal?: AbortSignal,
): Promise<LifecycleControlResult> {
  if (
    !control ||
    typeof control.read !== 'function' ||
    typeof control.apply !== 'function' ||
    typeof acquire !== 'function' ||
    !configuration ||
    !['review', 'planner'].includes(configuration.app) ||
    !input ||
    typeof input.deliveryId !== 'string' ||
    !UUID.test(input.deliveryId)
  ) {
    throw new InstallationReconciliationError('configuration');
  }
  const deliveryId = input.deliveryId;
  const configuredApp = configuration.app;
  const lifetime = new AbortController();
  let timeout = false;
  const abort = () => lifetime.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(() => {
    timeout = true;
    abort();
  }, 45_000);
  const check = () => {
    if (lifetime.signal.aborted) {
      throw new InstallationReconciliationError(timeout ? 'timeout' : 'cancelled');
    }
  };
  const wait = async <T>(operation: Promise<T>): Promise<T> => {
    // Attach a rejection handler even when cancellation already won. No late
    // acquisition result is ever allowed to proceed to an apply operation.
    void operation.catch(() => {});
    check();
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          onAbort = () =>
            reject(new InstallationReconciliationError(timeout ? 'timeout' : 'cancelled'));
          lifetime.signal.addEventListener('abort', onAbort, { once: true });
          if (lifetime.signal.aborted) onAbort();
        }),
      ]);
    } finally {
      if (onAbort) lifetime.signal.removeEventListener('abort', onAbort);
    }
  };
  try {
    check();
    const binding = Object.freeze({ ...(await wait(control.read(lifetime.signal))) });
    check();
    if (binding.app !== configuredApp) throw new InstallationReconciliationError('configuration');
    const observation = structuredClone(await wait(acquire(binding, lifetime.signal)));
    check();
    // Only the checked control capability determines identity and revision. The
    // SQL apply function independently validates every observation identity.
    const result = await wait(
      control.apply(
        { deliveryId, expectedRevision: binding.revision, expectedBinding: binding, observation },
        lifetime.signal,
      ),
    );
    check();
    return Object.freeze({ ...result });
  } catch (error) {
    check();
    if (error instanceof InstallationReconciliationError) throw error;
    throw new InstallationReconciliationError('unavailable');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    lifetime.abort();
  }
}

/** A delivery ID is printed before execution so operators can reuse it after uncertainty. */
export function createReconciliationDeliveryId(): string {
  return randomUUID();
}
