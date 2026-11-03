import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import {
  evaluateEnterprisePolicy,
  type EnterprisePolicyDecision,
  type EnterprisePolicyRequest,
  type EnterprisePolicyRequestInput,
} from '@ctr/core';
import {
  OpaRestPolicyEvaluator,
  recordEnterprisePolicyDecision,
  type ReviewLogRecord,
  type ReviewTelemetry,
} from '../src/index.js';
import type { Attributes } from '@opentelemetry/api';

const request: EnterprisePolicyRequestInput = {
  action: 'review.publish',
  tenantId: 'tenant-enterprise',
  repository: 'CompleteTech-Review/sandbox',
  risk: 'high',
  labels: ['security'],
  changedPaths: ['src/index.ts'],
  attributes: { security_approved: false },
};

function parsedRequest(): EnterprisePolicyRequest {
  return {
    action: 'review.publish',
    tenantId: 'tenant-enterprise',
    repository: 'CompleteTech-Review/sandbox',
    risk: 'high',
    labels: ['security'],
    changedPaths: ['src/index.ts'],
    attributes: { security_approved: false },
  };
}

describe('OPA REST evaluator', () => {
  it('posts the input to the OPA data endpoint and returns the result', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            result: { allowed: true, reasons: [], ruleId: 'publish-approval' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    const evaluator = new OpaRestPolicyEvaluator({
      url: 'http://opa:8181',
      fetchImpl: fetchMock as typeof fetch,
    });

    await expect(evaluator.evaluate(parsedRequest())).resolves.toEqual({
      allowed: true,
      reasons: [],
      ruleId: 'publish-approval',
    });

    const call = fetchMock.mock.calls[0];
    if (call === undefined) {
      throw new Error('expected a fetch call');
    }
    const [endpoint, init] = call as unknown as [URL, RequestInit];
    expect(String(endpoint)).toBe('http://opa:8181/v1/data/ctr/enterprise');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'content-type': 'application/json' });
    expect(JSON.parse(String(init.body))).toEqual({ input: parsedRequest() });
  });

  it('rejects non-2xx responses, missing results and invalid configuration', async () => {
    const unavailable = new OpaRestPolicyEvaluator({
      url: 'http://opa:8181',
      fetchImpl: vi.fn(async () => new Response('offline', { status: 503 })) as typeof fetch,
    });
    await expect(unavailable.evaluate(parsedRequest())).rejects.toThrow('HTTP 503');

    const empty = new OpaRestPolicyEvaluator({
      url: 'http://opa:8181',
      fetchImpl: vi.fn(async () => new Response('{}', { status: 200 })) as typeof fetch,
    });
    await expect(empty.evaluate(parsedRequest())).rejects.toThrow('did not include a result');

    expect(
      () => new OpaRestPolicyEvaluator({ url: 'http://opa:8181', policyPath: '../secret' }),
    ).toThrow('invalid OPA policy path');
    expect(() => new OpaRestPolicyEvaluator({ url: 'http://opa:8181', timeoutMs: 0 })).toThrow(
      'positive integer',
    );
  });

  it('works against a real loopback HTTP endpoint', async () => {
    let received: unknown;
    const server = createServer((incoming, outgoing) => {
      let body = '';
      incoming.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      incoming.on('end', () => {
        received = JSON.parse(body) as unknown;
        outgoing.writeHead(200, { 'content-type': 'application/json' });
        outgoing.end(
          JSON.stringify({ result: { allowed: false, reasons: ['blocked'], ruleId: 'r1' } }),
        );
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });

    try {
      const address = server.address() as AddressInfo;
      const evaluator = new OpaRestPolicyEvaluator({ url: `http://127.0.0.1:${address.port}` });
      await expect(evaluator.evaluate(parsedRequest())).resolves.toEqual({
        allowed: false,
        reasons: ['blocked'],
        ruleId: 'r1',
      });
      expect(received).toEqual({ input: parsedRequest() });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    }
  });

  it('fails closed when the OPA service is unavailable and records the evaluation', async () => {
    const evaluator = new OpaRestPolicyEvaluator({
      url: 'http://opa:8181',
      fetchImpl: vi.fn(async () => new Response('offline', { status: 503 })) as typeof fetch,
    });
    const decision = await evaluateEnterprisePolicy(
      { allowed: true, reasons: ['base note'] },
      request,
      evaluator.evaluate.bind(evaluator),
    );

    expect(decision.allowed).toBe(false);
    expect(decision.enterprise).toMatchObject({
      evaluated: true,
      allowed: false,
      failedClosed: true,
      reasons: ['enterprise policy evaluation failed'],
    });
  });
});

describe('enterprise policy telemetry', () => {
  const counters: { name: string; value: number; attributes: Attributes }[] = [];
  const logs: ReviewLogRecord[] = [];
  const telemetry = {
    startSpan: vi.fn(),
    recordCounter: (name: string, value: number, attributes: Attributes = {}) => {
      counters.push({ name, value, attributes });
    },
    recordHistogram: vi.fn(),
    log: (record: ReviewLogRecord) => {
      logs.push(record);
    },
  } as ReviewTelemetry;

  function decision(): EnterprisePolicyDecision {
    return {
      allowed: false,
      reasons: ['security review missing'],
      enterprise: {
        evaluated: true,
        allowed: false,
        reasons: ['security review missing'],
        ruleId: 'security',
        failedClosed: false,
        evaluatedAt: '2026-11-03T00:00:00.000Z',
      },
    };
  }

  it('records the enterprise evaluation as a counter and structured log', () => {
    counters.length = 0;
    logs.length = 0;
    recordEnterprisePolicyDecision(telemetry, { runId: 'run-1', tenantId: 'tenant-1' }, decision());

    expect(counters).toEqual([
      {
        name: 'ctr.enterprise_policy.evaluations',
        value: 1,
        attributes: { allowed: false, failed_closed: false },
      },
    ]);
    expect(logs).toEqual([
      expect.objectContaining({
        level: 'warn',
        event: 'enterprise.policy.evaluated',
        runId: 'run-1',
        tenantId: 'tenant-1',
        attributes: expect.objectContaining({
          allowed: false,
          enterprise_allowed: false,
          failed_closed: false,
          rule_id: 'security',
          reason_count: 1,
        }),
      }),
    ]);
  });

  it('does not record when no enterprise evaluator ran', () => {
    counters.length = 0;
    logs.length = 0;
    recordEnterprisePolicyDecision(
      telemetry,
      { runId: 'run-1', tenantId: 'tenant-1' },
      { allowed: true, reasons: [], enterprise: null },
    );
    expect(counters).toEqual([]);
    expect(logs).toEqual([]);
  });
});
