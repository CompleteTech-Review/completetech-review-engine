import {
  captureInstallationLifecycle,
  LifecycleCaptureError,
  type LifecycleBinding,
  type LifecycleObservation,
} from './lifecycle-client.js';

/** Privileged caller must obtain binding and signing configuration from trusted stores. */
export async function captureConfiguredInstallationLifecycle(
  binding: LifecycleBinding,
  configuration: Readonly<{ clientId: string; privateKeyPath: string }>,
  signal?: AbortSignal,
): Promise<LifecycleObservation> {
  try {
    if (
      !binding ||
      !['review', 'planner'].includes(binding.app) ||
      !configuration ||
      typeof configuration !== 'object' ||
      Object.keys(configuration).sort().join(',') !== 'clientId,privateKeyPath'
    )
      throw new LifecycleCaptureError('configuration');
    const { clientId, privateKeyPath } = configuration;
    if (
      typeof clientId !== 'string' ||
      !/^[A-Za-z0-9_.]{1,128}$/.test(clientId) ||
      typeof privateKeyPath !== 'string' ||
      !privateKeyPath.startsWith('/') ||
      privateKeyPath.length > 4096
    )
      throw new LifecycleCaptureError('configuration');
    const prefix = binding.app === 'review' ? 'CTR_REVIEW_APP' : 'CTR_PLANNER_APP';
    return await captureInstallationLifecycle(
      binding,
      {
        environment: {
          [`${prefix}_CLIENT_ID`]: clientId,
          [`${prefix}_PRIVATE_KEY_PATH`]: privateKeyPath,
        },
      },
      signal,
    );
  } catch (error) {
    if (error instanceof LifecycleCaptureError) throw error;
    throw new LifecycleCaptureError('configuration');
  }
}
