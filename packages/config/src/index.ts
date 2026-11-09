import { z } from 'zod';

export { loadEnvFile } from './load-env.js';

const booleanFromString = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((value) => value === true || value === 'true' || value === '1');

/** Billing channels. `disabled` is the default and needs no payment system. */
export const BILLING_MODES = ['disabled', 'marketplace', 'stripe', 'invoice'] as const;
export type BillingMode = (typeof BILLING_MODES)[number];
const BillingModeSchema = z.enum(BILLING_MODES);

/**
 * Runtime configuration, validated once at process start.
 *
 * Secrets are optional here because the API, worker and web app each need a
 * different subset; the deployment manifest is the source of truth for which
 * values are required in an environment. Nothing in this module logs a value.
 */
export const RuntimeConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: booleanFromString.default(false),
  DATABASE_URL: z.string().url().optional(),
  TEMPORAL_ADDRESS: z.string().min(1).optional(),
  GITHUB_APP_ID: z.string().regex(/^\d+$/).optional(),
  GITHUB_PRIVATE_KEY: z.string().min(1).optional(),
  GITHUB_WEBHOOK_SECRET: z.string().min(16).optional(),
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z.string().min(3).default('ctr-evidence'),
  AWS_ACCESS_KEY_ID: z.string().min(1).optional(),
  AWS_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  BILLING_MODE: BillingModeSchema.default('disabled'),
  PLANNER_WRITES: booleanFromString.default(false),
});
export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function parseConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  // A copied .env has blank placeholders for optional secrets. Treat blank as
  // unset instead of failing validation on an empty string.
  const defined = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== undefined && value !== ''),
  );
  const result = RuntimeConfigSchema.safeParse(defined);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new ConfigError(`Invalid configuration: ${issues}`);
  }
  return result.data;
}

/**
 * Resolve one raw `BILLING_MODE` value. Blank counts as unset and resolves to
 * `disabled`, matching `parseConfig`. Any other unrecognized value throws, so a
 * typo can never silently select a live billing channel.
 *
 * Call this per request or per process; never freeze the result into a build.
 */
export function parseBillingMode(value: string | undefined): BillingMode {
  if (value === undefined || value === '') {
    return 'disabled';
  }
  const result = BillingModeSchema.safeParse(value);
  if (!result.success) {
    throw new ConfigError(
      `Invalid configuration: BILLING_MODE must be one of ${BILLING_MODES.join(', ')}`,
    );
  }
  return result.data;
}

const SECRET_KEYS = new Set([
  'GITHUB_PRIVATE_KEY',
  'GITHUB_WEBHOOK_SECRET',
  'DATABASE_URL',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
]);

/** A safe view of the configuration for logs, diagnostics and dashboards. */
export function redactConfig(config: RuntimeConfig): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(config).map(([key, value]) => [
      key,
      SECRET_KEYS.has(key) && value !== undefined ? '[redacted]' : value,
    ]),
  );
}
