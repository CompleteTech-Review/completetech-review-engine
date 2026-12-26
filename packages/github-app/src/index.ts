import {
  createAdmissionCaptureClientInternal,
  type AdmissionBinding,
  type AdmissionCaptureClient,
} from './admission-capture.js';
import { createBaseConfigClientInternal } from './base-config.js';
import {
  createCheckRunClientInternal,
  type CheckRunBinding,
  type CheckRunClient,
} from './check-client.js';
import { listInternal, type App, type Delivery } from './client.js';
import { createSnapshotClientInternal } from './snapshot.js';
import type { InstallationBinding } from './installation-client.js';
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
export { captureConfiguredInstallationLifecycle } from './lifecycle.js';
export { LifecycleCaptureError } from './lifecycle-client.js';
export type {
  LifecycleBinding,
  LifecycleRepository,
  LifecycleObservation,
  LifecycleCaptureReason,
} from './lifecycle-client.js';

/** Privileged local operator operation; configuration is app-specific. */
export function listDeliveries(app: App, signal?: AbortSignal): Promise<Delivery[]> {
  return listInternal(app, process.env, fetch, signal);
}

/** Privileged caller supplies a trusted binding; this function does not authorize tenant claims. */
export function createSnapshotClient(binding: InstallationBinding) {
  return createSnapshotClientInternal(binding, process.env, fetch);
}

export type { BaseConfigClient, BaseConfigRequest, BaseConfigSource } from './base-config.js';
/** Privileged caller supplies a trusted installation binding and pinned base identity. */
export function createBaseConfigClient(binding: InstallationBinding) {
  return createBaseConfigClientInternal(binding, process.env, fetch);
}

export type {
  AdmissionBinding,
  AdmissionCapture,
  AdmissionCaptureClient,
  AdmissionPullRequest,
} from './admission-capture.js';
export { readReviewReadiness } from './review-readiness.js';
export function createAdmissionCaptureClient(binding: AdmissionBinding): AdmissionCaptureClient {
  return createAdmissionCaptureClientInternal(binding, process.env, fetch);
}

export { CheckRunError } from './check-client.js';
export type {
  CheckRunBinding,
  CheckRunClient,
  CheckRunAnnotations,
  CheckRunAnnotation,
  CheckRunCreate,
  CheckRunMetadata,
  CheckRunOutput,
  CheckRunReason,
  CheckRunStatus,
  CheckRunUpdate,
} from './check-client.js';

/** Privileged caller supplies a trusted App, installation and repository binding. */
export function createCheckRunClient(binding: CheckRunBinding): CheckRunClient {
  return createCheckRunClientInternal(binding, process.env, fetch);
}

export {
  classifyGitHubRequest,
  createWriteQueue,
  DEFAULT_WRITE_QUEUE_LIMITS,
  GITHUB_SECONDARY_RATE_LIMITS,
  maxWritesInWindow,
  requestPoints,
  WriteQueueError,
} from './write-queue.js';
export type {
  GitHubRequestKind,
  TokenBucketLimit,
  WriteQueue,
  WriteQueueLimits,
  WriteQueueOptions,
  WriteQueueReason,
  WriteRequest,
} from './write-queue.js';
