import type { EnterprisePolicyDecision, EnterprisePolicyEvaluator } from '@ctr/core';
import type { ReviewTelemetry } from './telemetry.js';

export interface OpaRestPolicyEvaluatorOptions {
  /** OPA base URL, for example `http://opa:8181`. */
  readonly url: string;
  /** Data path to the decision document; defaults to `ctr/enterprise`. */
  readonly policyPath?: string;
  /** Request timeout in milliseconds; defaults to 5000. */
  readonly timeoutMs?: number;
  /** Extra headers, for example an authorization token supplied by the host. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Test seam; defaults to the global fetch. */
  readonly fetchImpl?: typeof fetch;
}

const POLICY_SEGMENT = /^[A-Za-z0-9_-]+$/;

/**
 * OPA REST client. It POSTs `{ input: request }` to
 * `/v1/data/<policyPath>` and returns the raw `result` document for the core
 * tighten-only combiner to validate. Network, timeout and response-shape failures
 * propagate so the combiner can fail closed.
 */
export class OpaRestPolicyEvaluator {
  private readonly endpoint: URL;
  private readonly timeoutMs: number;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpaRestPolicyEvaluatorOptions) {
    const base = new URL(options.url);
    const segments = (options.policyPath ?? 'ctr/enterprise').split('/');
    if (segments.some((segment) => !POLICY_SEGMENT.test(segment))) {
      throw new Error('invalid OPA policy path');
    }
    if (
      options.timeoutMs !== undefined &&
      (!Number.isInteger(options.timeoutMs) || options.timeoutMs <= 0)
    ) {
      throw new Error('OPA timeout must be a positive integer');
    }

    this.endpoint = new URL(
      `/v1/data/${segments.map((segment) => encodeURIComponent(segment)).join('/')}`,
      base,
    );
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.headers = {
      'content-type': 'application/json',
      ...(options.headers ?? {}),
    };
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  readonly evaluate: EnterprisePolicyEvaluator = async (request) => {
    const response = await this.fetchImpl(this.endpoint, {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify({ input: request }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`OPA request failed with HTTP ${response.status}`);
    }

    const body = (await response.json()) as { result?: unknown };
    if (body.result === undefined) {
      throw new Error('OPA response did not include a result');
    }
    return body.result;
  };
}

export interface EnterprisePolicyTelemetryContext {
  readonly runId: string;
  readonly tenantId: string;
}

/**
 * Record the custom-policy evaluation on the review telemetry seam. The decision
 * record itself is already returned by `evaluateEnterprisePolicy`; this adds the
 * operator-facing counter and structured log.
 */
export function recordEnterprisePolicyDecision(
  telemetry: ReviewTelemetry,
  context: EnterprisePolicyTelemetryContext,
  decision: EnterprisePolicyDecision,
): void {
  if (decision.enterprise === null) {
    return;
  }

  const enterprise = decision.enterprise;
  telemetry.recordCounter('ctr.enterprise_policy.evaluations', 1, {
    allowed: enterprise.allowed,
    failed_closed: enterprise.failedClosed,
  });

  const attributes: Record<string, string | number | boolean> = {
    allowed: decision.allowed,
    enterprise_allowed: enterprise.allowed,
    failed_closed: enterprise.failedClosed,
    reason_count: decision.reasons.length,
  };
  if (enterprise.ruleId !== undefined) {
    attributes['rule_id'] = enterprise.ruleId;
  }

  telemetry.log({
    level: enterprise.failedClosed ? 'error' : enterprise.allowed ? 'info' : 'warn',
    event: 'enterprise.policy.evaluated',
    runId: context.runId,
    tenantId: context.tenantId,
    timestamp: new Date().toISOString(),
    attributes,
  });
}
