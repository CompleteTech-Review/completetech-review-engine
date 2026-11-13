import { listInternal, type App, type Delivery } from './client.js';
export { DeliveryError } from './client.js';
export type { App, Delivery, Reason } from './client.js';
export {
  openCheckClient,
  CheckClientError,
  type CheckBinding,
  type CheckClient,
  type CheckMetadata,
  type CompletedCheck,
} from './check-client.js';

/** Privileged local operator operation; configuration is app-specific. */
export function listDeliveries(app: App, signal?: AbortSignal): Promise<Delivery[]> {
  return listInternal(app, process.env, fetch, signal);
}
