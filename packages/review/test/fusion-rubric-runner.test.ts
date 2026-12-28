import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runFusionRubrics, type FusionTurnRequest } from '../src/fusion-rubric-runner.js';

const manifest = (key: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../schemas/specialists/agent-${key}.v1.json`, import.meta.url),
      'utf8',
    ),
  );
const candidates = () => [manifest('clean-code'), manifest('test-pilot')];
const input = () => {
  const manifests = candidates();
  return {
    manifests,
    mandatory: [] as string[],
    risk: 'low',
    sharedContext: 'shared diff',
    rubrics: manifests.map((m: { key: string; rubricRef: { key: string; version: string } }) => ({
      agentKey: m.key,
      ref: m.rubricRef,
      text: `Rubric for ${m.key}`,
    })),
  };
};

describe('offline fusion rubric runner', () => {
  it('sends one request with one shared context and separately owned pinned rubrics', async () => {
    const turn = vi.fn(async (_request: FusionTurnRequest) => 'raw result');
    const data = input();
    expect(await runFusionRubrics(data, turn)).toBe('raw result');
    expect(turn).toHaveBeenCalledOnce();
    const request = turn.mock.calls[0]![0];
    expect(request.sharedContext).toBe('shared diff');
    expect(request.instructions).toMatch(/each.*agent/i);
    expect(request.sections).toEqual(
      data.rubrics.map((r) => ({
        agentKey: r.agentKey,
        rubricRef: r.ref,
        rubric: r.text,
        instruction: expect.stringContaining(r.agentKey),
      })),
    );
    expect(JSON.stringify(request).split('shared diff')).toHaveLength(2);
  });

  it.each([
    [
      'non-low risk',
      (x: ReturnType<typeof input>) => {
        x.risk = 'high';
      },
    ],
    [
      'mandatory member',
      (x: ReturnType<typeof input>) => {
        x.mandatory = ['clean-code'];
      },
    ],
    [
      'missing mandatory list',
      (x: ReturnType<typeof input>) => {
        delete (x as { mandatory?: string[] }).mandatory;
      },
    ],
    [
      'ineligible member',
      (x: ReturnType<typeof input>) => {
        x.manifests[0].fusion.eligible = false;
      },
    ],
    [
      'invalid manifest',
      (x: ReturnType<typeof input>) => {
        delete x.manifests[0].budget;
      },
    ],
    [
      'forbidden member',
      (x: ReturnType<typeof input>) => {
        x.manifests[0] = manifest('data-guard');
      },
    ],
    [
      'duplicate member',
      (x: ReturnType<typeof input>) => {
        x.manifests[1] = x.manifests[0];
      },
    ],
    [
      'missing rubric',
      (x: ReturnType<typeof input>) => {
        x.rubrics.pop();
      },
    ],
    [
      'duplicate rubric',
      (x: ReturnType<typeof input>) => {
        x.rubrics.push(x.rubrics[0]!);
      },
    ],
    [
      'wrong pin',
      (x: ReturnType<typeof input>) => {
        x.rubrics[0]!.ref = { key: 'wrong-key', version: '1.0.0' };
      },
    ],
    [
      'empty rubric',
      (x: ReturnType<typeof input>) => {
        x.rubrics[0]!.text = '  ';
      },
    ],
    [
      'oversized input',
      (x: ReturnType<typeof input>) => {
        x.sharedContext = 'x'.repeat(300_000);
      },
    ],
  ])('rejects %s before calling the turn', async (_name, mutate) => {
    const data = input();
    mutate(data);
    const turn = vi.fn(async () => 'result');
    await expect(runFusionRubrics(data, turn)).rejects.toThrow();
    expect(turn).not.toHaveBeenCalled();
  });

  it('does not call an already cancelled turn and forwards cancellation during a call', async () => {
    const controller = new AbortController();
    controller.abort();
    const turn = vi.fn(async () => 'result');
    await expect(runFusionRubrics(input(), turn, controller.signal)).rejects.toThrow();
    expect(turn).not.toHaveBeenCalled();
    const active = new AbortController();
    const waiting = vi.fn(
      (_request: FusionTurnRequest, signal?: AbortSignal) =>
        new Promise<string>((_resolve, reject) => {
          signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
        }),
    );
    const result = runFusionRubrics(input(), waiting, active.signal);
    active.abort(new Error('cancelled'));
    await expect(result).rejects.toThrow('cancelled');
    expect(waiting).toHaveBeenCalledOnce();
  });

  it('surfaces turn failures without retrying', async () => {
    const turn = vi.fn(async () => {
      throw new Error('turn failed');
    });
    await expect(runFusionRubrics(input(), turn)).rejects.toThrow('turn failed');
    expect(turn).toHaveBeenCalledOnce();
  });
});
