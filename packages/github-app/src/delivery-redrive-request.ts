import type { App } from './app-auth.js';

export type DeliveryRedriveResult = 'acknowledged' | 'unavailable';
export type DeliveryRedriveTransport = (url: string | URL, init: RequestInit) => Promise<Response>;
export type DeliveryRedriveAuthorizer = (app: App, signal: AbortSignal) => Promise<string>;
export type DeliveryRedriveRequestSender = Readonly<{
  /** Acknowledgment confirms accepted submission only, not the resulting delivery outcome. */
  send(app: App, deliveryId: number, requestId: string): Promise<DeliveryRedriveResult>;
}>;
export type DeliveryRedriveRequestOptions = Readonly<{
  authorize: DeliveryRedriveAuthorizer;
  transport: DeliveryRedriveTransport;
  timeoutMs?: number;
  signal?: AbortSignal;
}>;

const ENDPOINT_ORIGIN = 'https://api.github.com';
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 10_000;
const MAX_TOKEN_LENGTH = 4096;
const TOKEN_PATTERN = /^[!-~]+$/;

function isApp(value: unknown): value is App {
  return value === 'review' || value === 'planner';
}

function isPositiveDeliveryId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isLocalClaimId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.trim() === value && !/\s/u.test(value)
  );
}

function isValidToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_TOKEN_LENGTH &&
    TOKEN_PATTERN.test(value)
  );
}

function raceWithAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(new Error('aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

// This internal seam has no live fetch, environment, or JWT signing defaults.
export function createDeliveryRedriveSenderInternal(
  options: DeliveryRedriveRequestOptions,
): DeliveryRedriveRequestSender {
  if (
    !options ||
    typeof options.authorize !== 'function' ||
    typeof options.transport !== 'function'
  ) {
    throw new Error('Injected authorize and transport functions are required');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > MAX_TIMEOUT_MS
  ) {
    throw new Error('Invalid redrive request timeout');
  }

  return {
    async send(app: App, deliveryId: number, requestId: string): Promise<DeliveryRedriveResult> {
      if (!isApp(app) || !isPositiveDeliveryId(deliveryId) || !isLocalClaimId(requestId)) {
        return 'unavailable';
      }
      if (options.signal?.aborted) {
        return 'unavailable';
      }

      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      options.signal?.addEventListener('abort', onExternalAbort, { once: true });
      const timer = setTimeout(() => {
        controller.abort();
      }, timeoutMs);

      try {
        const token = await raceWithAbort(
          Promise.resolve().then(() => options.authorize(app, controller.signal)),
          controller.signal,
        );
        if (!isValidToken(token) || controller.signal.aborted) {
          return 'unavailable';
        }

        const url = new URL(`/app/hook/deliveries/${deliveryId}/attempts`, ENDPOINT_ORIGIN);
        const response = await raceWithAbort(
          Promise.resolve().then(() =>
            options.transport(url, {
              method: 'POST',
              redirect: 'manual',
              signal: controller.signal,
              headers: {
                Accept: 'application/vnd.github+json',
                'User-Agent': 'ctr-app-deliveries',
                Authorization: `Bearer ${token}`,
                'X-GitHub-Api-Version': '2026-03-10',
              },
            }),
          ),
          controller.signal,
        );

        await response.body?.cancel().catch(() => {});
        return response.status === 202 ? 'acknowledged' : 'unavailable';
      } catch {
        // Ambiguous failures stay unavailable without retrying or leaking secrets or bodies.
        return 'unavailable';
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}
