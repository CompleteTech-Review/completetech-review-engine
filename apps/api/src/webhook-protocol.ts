/** Server-owned product App namespaces; never derived from a webhook payload. */
export const WEBHOOK_APPS = ['review', 'planner'] as const;
export type WebhookApp = (typeof WEBHOOK_APPS)[number];
