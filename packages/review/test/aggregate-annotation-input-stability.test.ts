import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  createAggregateCheckLifecycle,
  type CheckRunAnnotation,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';

const headSha = 'a'.repeat(40);
const runId = '0123456789abcdef0123456789abcdef';
const detailsUrl = `https://app.example.test/dashboard/runs/${runId}`;
const composed = {
  runId,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: headSha,
    status: 'completed' as const,
    conclusion: 'neutral' as const,
    output: { title: AGGREGATE_CHECK_NAME, summary: 'summary', text: 'text' },
  },
};
const annotation = (path: string, message = path): CheckRunAnnotation => ({
  path,
  start_line: 1,
  end_line: 1,
  annotation_level: 'notice',
  message,
});

function setup(
  onAppend?: (
    items: readonly CheckRunAnnotation[],
    output: { title: string; summary: string; text: string },
  ) => Promise<void>,
  onGet?: () => Promise<void>,
) {
  const calls: string[] = [];
  const current: CheckRunRecord = {
    id: 42,
    name: AGGREGATE_CHECK_NAME,
    headSha,
    externalId: `run:${runId}`,
    status: 'in_progress',
    conclusion: null,
    detailsUrl,
  };
  const writer: CheckRunWriter = {
    async get() {
      calls.push('get');
      await onGet?.();
      return current;
    },
    async create() {
      throw new Error('unexpected create');
    },
    async appendAnnotations(_id, output, items) {
      calls.push('append');
      await onAppend?.(items, output);
    },
    async update(_id, request) {
      calls.push('update');
      return {
        ...current,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
      };
    },
  };
  const lifecycle = createAggregateCheckLifecycle(writer, {
    runId,
    headSha,
    dashboardOrigin: 'https://app.example.test',
    existing: { id: 42, status: 'in_progress' },
  });
  return { calls, lifecycle };
}

describe('aggregate annotation input stability', () => {
  it.each([
    ['undefined', undefined],
    ['different annotations', [annotation('replacement.ts')]],
  ])(
    'uses the first annotations value even if a getter later returns %s',
    async (_label, later) => {
      const { calls, lifecycle } = setup();
      const first = [annotation('first.ts')];
      let reads = 0;
      const payload = { ...composed } as typeof composed & {
        annotations?: readonly CheckRunAnnotation[];
      };
      Object.defineProperty(payload, 'annotations', {
        get() {
          reads += 1;
          return reads === 1 ? first : later;
        },
      });

      await lifecycle.complete(payload);
      expect(reads).toBe(1);
      expect(calls).toEqual(['get', 'append', 'update']);
    },
  );

  it('rejects sparse arrays and throwing fields without writing or consuming the transition', async () => {
    const { calls, lifecycle } = setup();
    const sparse = new Array(1) as CheckRunAnnotation[];
    await expect(lifecycle.complete({ ...composed, annotations: sparse })).rejects.toMatchObject({
      reason: 'configuration',
    });
    const throwing = Object.defineProperty({}, 'path', {
      get() {
        throw new Error('field read');
      },
    }) as CheckRunAnnotation;
    await expect(
      lifecycle.complete({ ...composed, annotations: [throwing] }),
    ).rejects.toMatchObject({
      reason: 'configuration',
    });
    expect(calls).toEqual([]);
    expect(lifecycle.status).toBe('in_progress');
  });

  it('rejects invalid entries as configuration and accepts a later valid retry', async () => {
    const { calls, lifecycle } = setup();
    await expect(
      lifecycle.complete({ ...composed, annotations: [annotation('', 'bad')] }),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(calls).toEqual([]);
    await expect(
      lifecycle.complete({ ...composed, annotations: [annotation('good.ts')] }),
    ).resolves.toMatchObject({
      status: 'completed',
      conclusion: 'neutral',
      detailsUrl,
    });
    expect(calls).toEqual(['get', 'append', 'update']);
  });

  it('preserves duplicate annotations across a batch boundary and terminal output', async () => {
    const received: readonly CheckRunAnnotation[][] = [];
    const { calls, lifecycle } = setup(async (items) => {
      (received as CheckRunAnnotation[][]).push(items.map((item) => ({ ...item })));
    });
    const repeated = annotation('same.ts', 'duplicate');
    const annotations = [
      ...Array.from({ length: 50 }, (_, i) => annotation(`f${i}.ts`)),
      repeated,
      repeated,
    ];
    const result = await lifecycle.complete({ ...composed, annotations });
    expect(received[0]).toEqual(annotations);
    expect(calls).toEqual(['get', 'append', 'update']);
    expect(result.conclusion).toBe('neutral');
    expect(result.detailsUrl).toBe(detailsUrl);
  });

  it('delivers the captured list after a delayed readback with bounded output unchanged', async () => {
    let releaseRead!: () => void;
    let readStarted!: () => void;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const started = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    let delivered: readonly CheckRunAnnotation[] = [];
    let appendedSummary = '';
    const { calls, lifecycle } = setup(
      async (items, output) => {
        delivered = items.map((item) => ({ ...item }));
        appendedSummary = output.summary;
      },
      async () => {
        readStarted();
        await readGate;
      },
    );
    const annotations = [annotation('before.ts')];
    const payload = {
      ...composed,
      check: {
        ...composed.check,
        output: { ...composed.check.output, summary: '🌱'.repeat(65_536) },
      },
      annotations,
    };
    const completing = lifecycle.complete(payload);
    await started;
    annotations[0] = annotation('after.ts');
    releaseRead();
    const record = await completing;
    expect(calls).toEqual(['get', 'append', 'update']);
    expect(delivered).toEqual([annotation('before.ts')]);
    expect(Array.from(appendedSummary)).toHaveLength(65_535);
    expect(record.conclusion).toBe('neutral');
    expect(record.detailsUrl).toBe(detailsUrl);
  });

  it('allows valid retry after a getter throws before the lifecycle step', async () => {
    const { calls, lifecycle } = setup();
    const payload = { ...composed } as typeof composed & {
      annotations?: readonly CheckRunAnnotation[];
    };
    Object.defineProperty(payload, 'annotations', {
      get() {
        throw new Error('unstable list');
      },
    });
    await expect(lifecycle.complete(payload)).rejects.toMatchObject({ reason: 'configuration' });
    await expect(
      lifecycle.complete({ ...composed, annotations: [annotation('retry.ts')] }),
    ).resolves.toMatchObject({
      status: 'completed',
    });
    expect(calls).toEqual(['get', 'append', 'update']);
  });
});
