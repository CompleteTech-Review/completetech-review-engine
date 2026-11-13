import { listInternal, type App, type Delivery } from './client.js';
import { createSnapshotClientInternal } from './snapshot.js';
import type { InstallationBinding } from './installation-client.js';
import { createAdmissionCaptureClientInternal } from './admission-capture.js';
import type { AdmissionBinding, AdmissionCaptureClient } from './admission-capture.js';
export { DeliveryError } from './client.js';
export type { App, Delivery, Reason } from './client.js';
export { SnapshotError } from './snapshot.js';
export type {
  PullRequestSnapshot,
  SnapshotClient,
  SnapshotFile,
  SnapshotReason,
  SnapshotRequest,
} from './snapshot.js';
export type { InstallationBinding } from './installation-client.js';
export type {
  AdmissionBinding,
  AdmissionCapture,
  AdmissionCaptureClient,
  AdmissionPullRequest,
} from './admission-capture.js';

/** Privileged local operator operation; configuration is app-specific. */
export function listDeliveries(app: App, signal?: AbortSignal): Promise<Delivery[]> {
  return listInternal(app, process.env, fetch, signal);
}

/** Privileged caller supplies a trusted binding; this function does not authorize tenant claims. */
export function createSnapshotClient(binding: InstallationBinding) {
  return createSnapshotClientInternal(binding, process.env, fetch);
}

/** Trusted server capture, including actual PR metadata and configured App identity verification. */
export function createAdmissionCaptureClient(binding: AdmissionBinding): AdmissionCaptureClient {
  return createAdmissionCaptureClientInternal(binding, process.env, fetch);
}
