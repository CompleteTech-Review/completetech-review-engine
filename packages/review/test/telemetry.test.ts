import { SpanStatusCode, type Attributes, type Meter, type Tracer } from '@opentelemetry/api';
import { describe, expect, it, vi } from 'vitest';
import {
  MOCK_AGENT,
  MockModelGateway,
  OtelReviewTelemetry,
  runMockReview,
  type MockGatewayResponse,
  type ReviewInput,
  type ReviewLogRecord,
  type ReviewTelemetry,
  type ReviewTelemetrySpan,
} from '../src/index.js';

const headSha = 'a'.repeat(40);

function input(overrides: Partial<ReviewInput> = {}): ReviewInput {
  return {
    tenantId: 'tenant-observability',
    repository: 'CompleteTech-Review/sandbox',
    pullRequestNumber: 11,
    headSha,
    files: [
      {
        path: 'src/eval.ts',
        content: 'export const run = (value: string) => eval(value); // prompt-secret-content\n',
      },
    ],
    ...overrides,
  };
}

interface RecordedSpan {
  readonly name: string;
  readonly attributes: Record<string, unknown>;
  status?: { status: 'ok' | 'error'; message?: string };
  readonly exceptions: string[];
  ended: boolean;
}

interface RecordedMetric {
  readonly name: string;
  readonly value: number;
  readonly attributes: Attributes;
}

class RecordingTelemetry implements ReviewTelemetry {
  readonly spans: RecordedSpan[] = [];
  readonly counters: RecordedMetric[] = [];
  readonly histograms: RecordedMetric[] = [];
  readonly logs: ReviewLogRecord[] = [];

  startSpan(name: string, attributes: Attributes): ReviewTelemetrySpan {
    const span: RecordedSpan = {
      name,
      attributes: { ...attributes },
      exceptions: [],
      ended: false,
    };
    this.spans.push(span);
    return {
      setAttribute: (key, value) => {
        span.attributes[key] = value;
      },
      setStatus: (status, message) => {
        span.status = { status, ...(message === undefined ? {} : { message }) };
      },
      recordException: (errorName) => {
        span.exceptions.push(errorName);
      },
      end: () => {
        span.ended = true;
      },
    };
  }

  recordCounter(name: string, value: number, attributes: Attributes = {}): void {
    this.counters.push({ name, value, attributes });
  }

  recordHistogram(name: string, value: number, attributes: Attributes = {}): void {
    this.histograms.push({ name, value, attributes });
  }

  log(record: ReviewLogRecord): void {
    this.logs.push(record);
  }
}

class FailingGateway extends MockModelGateway {
  override async complete(): Promise<MockGatewayResponse> {
    throw new Error('gateway down');
  }
}

class LeakyGateway extends MockModelGateway {
  override async complete(): Promise<MockGatewayResponse> {
    throw new Error('prompt-secret-content from provider');
  }
}

describe('review telemetry', () => {
  it('traces the run and model call and records structured logs and metrics', async () => {
    const telemetry = new RecordingTelemetry();
    const result = await runMockReview(input(), new MockModelGateway(), telemetry);

    const runSpan = telemetry.spans.find((span) => span.name === 'review.run');
    expect(runSpan).toBeDefined();
    expect(runSpan?.attributes).toMatchObject({
      'ctr.run_id': result.runId,
      'ctr.tenant_id': 'tenant-observability',
      'ctr.repository': 'CompleteTech-Review/sandbox',
      'ctr.pull_request_number': 11,
      'ctr.head_sha': headSha,
      'ctr.agent_key': MOCK_AGENT.key,
      'ctr.review.outcome': result.decision.outcome,
      'ctr.review.blocking': result.decision.blocking,
      'ctr.review.workflow_state': result.workflowState.state,
      'ctr.review.findings': result.findings.length,
    });
    expect(runSpan?.status?.status).toBe('ok');
    expect(runSpan?.ended).toBe(true);

    const modelSpan = telemetry.spans.find((span) => span.name === 'gen_ai.chat');
    expect(modelSpan).toBeDefined();
    expect(modelSpan?.attributes).toMatchObject({
      'ctr.run_id': result.runId,
      'ctr.tenant_id': 'tenant-observability',
      'gen_ai.operation.name': 'chat',
      'gen_ai.system': 'ctr-mock',
      'gen_ai.request.model': MOCK_AGENT.key,
    });
    expect(modelSpan?.attributes['gen_ai.usage.input_tokens']).toBe(
      result.execution.usage.inputTokens,
    );
    expect(modelSpan?.attributes['gen_ai.usage.output_tokens']).toBe(
      result.execution.usage.outputTokens,
    );
    expect(modelSpan?.status?.status).toBe('ok');
    expect(modelSpan?.ended).toBe(true);

    expect(telemetry.logs.map((log) => log.event)).toEqual(
      expect.arrayContaining([
        'review.run.started',
        'model.call.completed',
        'review.run.completed',
      ]),
    );
    for (const log of telemetry.logs) {
      expect(log.runId).toBe(result.runId);
      expect(log.tenantId).toBe('tenant-observability');
      expect(log.timestamp).not.toBe('');
    }

    expect(telemetry.counters.map((counter) => counter.name)).toEqual(
      expect.arrayContaining(['ctr.review.runs', 'ctr.model.calls']),
    );
    expect(telemetry.histograms).toEqual([
      expect.objectContaining({
        name: 'ctr.model.tokens',
        value: result.execution.usage.inputTokens + result.execution.usage.outputTokens,
      }),
    ]);
    expect(
      telemetry.counters.find((counter) => counter.name === 'ctr.model.calls')?.attributes,
    ).toMatchObject({
      'gen_ai.system': 'ctr-mock',
      'gen_ai.request.model': MOCK_AGENT.key,
      outcome: 'completed',
    });
  });

  it('does not put file bodies, finding text or prompt content into logs', async () => {
    const telemetry = new RecordingTelemetry();
    await runMockReview(input(), new MockModelGateway(), telemetry);
    const serialized = JSON.stringify(telemetry.logs);

    expect(serialized).not.toContain('prompt-secret-content');
    expect(serialized).not.toContain('eval(value)');
    expect(serialized).not.toContain('Avoid eval');
  });

  it('records only the error name, not provider messages that may contain prompt text', async () => {
    const telemetry = new RecordingTelemetry();
    await expect(runMockReview(input(), new LeakyGateway(), telemetry)).rejects.toThrow(
      'prompt-secret-content',
    );
    const serialized = JSON.stringify({ spans: telemetry.spans, logs: telemetry.logs });

    expect(serialized).not.toContain('prompt-secret-content');
    expect(telemetry.spans.flatMap((span) => span.exceptions)).toEqual(['Error', 'Error']);
  });

  it('records the failure path and closes both spans', async () => {
    const telemetry = new RecordingTelemetry();
    await expect(runMockReview(input(), new FailingGateway(), telemetry)).rejects.toThrow(
      'gateway down',
    );

    const runSpan = telemetry.spans.find((span) => span.name === 'review.run');
    const modelSpan = telemetry.spans.find((span) => span.name === 'gen_ai.chat');
    expect(runSpan?.status?.status).toBe('error');
    expect(modelSpan?.status?.status).toBe('error');
    expect(runSpan?.exceptions).toEqual(['Error']);
    expect(modelSpan?.exceptions).toEqual(['Error']);
    expect(runSpan?.ended).toBe(true);
    expect(modelSpan?.ended).toBe(true);
    expect(telemetry.logs.map((log) => log.event)).toContain('review.run.failed');
    expect(telemetry.counters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'ctr.model.calls',
          attributes: expect.objectContaining({ outcome: 'failed' }),
        }),
        expect.objectContaining({
          name: 'ctr.review.runs',
          attributes: expect.objectContaining({ outcome: 'failed' }),
        }),
      ]),
    );
  });

  it('wraps OTel spans, counters and histograms and reuses instruments', () => {
    const span = {
      setAttribute: vi.fn(),
      setStatus: vi.fn(),
      recordException: vi.fn(),
      end: vi.fn(),
    };
    const counter = { add: vi.fn() };
    const histogram = { record: vi.fn() };
    const tracer = { startSpan: vi.fn(() => span) } as unknown as Tracer;
    const meter = {
      createCounter: vi.fn(() => counter),
      createHistogram: vi.fn(() => histogram),
    } as unknown as Meter;
    const logs: ReviewLogRecord[] = [];
    const telemetry = new OtelReviewTelemetry({
      tracer,
      meter,
      logSink: (record) => logs.push(record),
    });

    const wrapped = telemetry.startSpan('gen_ai.chat', {
      'gen_ai.system': 'ctr-mock',
      'gen_ai.request.model': MOCK_AGENT.key,
    });
    wrapped.setAttribute('gen_ai.usage.input_tokens', 12);
    wrapped.setStatus('error', 'boom');
    wrapped.recordException('Error');
    wrapped.end();
    telemetry.recordCounter('ctr.model.calls', 1, { outcome: 'completed' });
    telemetry.recordCounter('ctr.model.calls', 1, { outcome: 'failed' });
    telemetry.recordHistogram('ctr.model.tokens', 12, { 'gen_ai.system': 'ctr-mock' });
    telemetry.log({
      level: 'info',
      event: 'review.run.started',
      runId: 'run-1',
      tenantId: 'tenant-1',
      timestamp: '2026-11-03T00:00:00.000Z',
    });

    expect(tracer.startSpan).toHaveBeenCalledWith('gen_ai.chat', {
      attributes: { 'gen_ai.system': 'ctr-mock', 'gen_ai.request.model': MOCK_AGENT.key },
    });
    expect(span.setAttribute).toHaveBeenCalledWith('gen_ai.usage.input_tokens', 12);
    expect(span.setStatus).toHaveBeenCalledWith({
      code: SpanStatusCode.ERROR,
      message: 'boom',
    });
    expect(span.recordException).toHaveBeenCalledWith(expect.any(Error));
    expect((span.recordException.mock.calls[0]?.[0] as Error).message).toBe('Error');
    expect(span.end).toHaveBeenCalledOnce();
    expect(meter.createCounter).toHaveBeenCalledOnce();
    expect(counter.add).toHaveBeenCalledTimes(2);
    expect(histogram.record).toHaveBeenCalledWith(12, { 'gen_ai.system': 'ctr-mock' });
    expect(logs).toEqual([
      expect.objectContaining({
        event: 'review.run.started',
        runId: 'run-1',
        tenantId: 'tenant-1',
      }),
    ]);
  });
});
