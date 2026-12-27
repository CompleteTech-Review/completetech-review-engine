import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runBalancedWorkflowSmoke } from '../src/balanced-workflow-smoke.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-balanced-v1.json', import.meta.url),
    'utf8',
  ),
);
const fixture = { revision: 'fixture-revision-v1', diff: 'synthetic clean diff' };

describe('balanced workflow smoke', () => {
  it.each([
    { diff: 'synthetic clean diff', verify: false, trace: ['start', 'standard', 'finish'] },
    {
      diff: 'synthetic changed diff',
      verify: true,
      trace: ['start', 'standard', 'verify', 'finish'],
    },
  ])('runs the selected path for $diff', async ({ diff, verify, trace }) => {
    const input = { ...fixture, diff };
    const standard = vi.fn(async () => 'standard result');
    const decide = vi.fn(async () => verify);
    const verification = vi.fn(async () => 'verification result');
    const result = await runBalancedWorkflowSmoke(document, input, {
      standard,
      decide,
      verification,
    });
    expect(result.status).toBe('completed');
    expect(result.trace.map((entry) => entry.nodeId)).toEqual(trace);
    expect(result.trace.every((entry) => entry.status === 'succeeded')).toBe(true);
    expect(result.replay).toEqual({
      ready: [],
      waiting: [],
      prevented: [],
      completed: [...trace].sort(),
    });
    expect(standard).toHaveBeenCalledOnce();
    expect(standard).toHaveBeenCalledWith({ fixture: input, nodeId: 'standard' });
    expect(decide).toHaveBeenCalledOnce();
    expect(decide).toHaveBeenCalledWith({ fixture: input, standardResult: 'standard result' });
    expect(verification).toHaveBeenCalledTimes(verify ? 1 : 0);
    if (verify)
      expect(verification).toHaveBeenCalledWith({
        fixture: input,
        nodeId: 'verify',
        standardResult: 'standard result',
      });
  });

  it('records failed verification and prevents finish', async () => {
    const result = await runBalancedWorkflowSmoke(document, fixture, {
      standard: async () => 'standard result',
      decide: async () => true,
      verification: async () => {
        throw new Error('verification failed');
      },
    });
    expect(result.status).toBe('failed');
    expect(result.trace).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'standard', status: 'succeeded' },
      { nodeId: 'verify', status: 'failed' },
    ]);
    expect(result.replay.prevented).toEqual(['finish']);
    expect(result.replay.completed).toEqual(['standard', 'start', 'verify']);
  });

  it('stops on standard or decision failure and never runs verification', async () => {
    const verification = vi.fn(async () => 'result');
    const decide = vi.fn(async () => true);
    const standardFailure = await runBalancedWorkflowSmoke(document, fixture, {
      standard: async () => {
        throw new Error('failure');
      },
      decide,
      verification,
    });
    expect(standardFailure.status).toBe('failed');
    expect(standardFailure.trace.map((x) => x.nodeId)).toEqual(['start', 'standard']);
    expect(standardFailure.replay.prevented).toEqual(['finish', 'verify']);
    expect(decide).not.toHaveBeenCalled();
    const decisionFailure = await runBalancedWorkflowSmoke(document, fixture, {
      standard: async () => 'result',
      decide: async () => {
        throw new Error('failure');
      },
      verification,
    });
    expect(decisionFailure.status).toBe('failed');
    expect(decisionFailure.trace.map((x) => x.nodeId)).toEqual(['start', 'standard']);
    expect(decisionFailure.replay.ready).toEqual(['verify']);
    expect(verification).not.toHaveBeenCalled();
  });

  it('rejects malformed graphs before handlers and refuses a nonboolean decision', async () => {
    const standard = vi.fn(async () => 'result');
    const verification = vi.fn(async () => 'result');
    const handlers = { standard, decide: async () => true, verification };
    await expect(runBalancedWorkflowSmoke({}, fixture, handlers)).rejects.toThrow();
    const altered = structuredClone(document) as { nodes: { id: string; dependsOn: string[] }[] };
    altered.nodes.find((n) => n.id === 'finish')!.dependsOn = ['standard'];
    await expect(runBalancedWorkflowSmoke(altered, fixture, handlers)).rejects.toThrow();
    expect(standard).not.toHaveBeenCalled();
    const result = await runBalancedWorkflowSmoke(document, fixture, {
      standard,
      decide: async () => 'yes' as unknown as boolean,
      verification,
    });
    expect(result.status).toBe('failed');
    expect(result.trace.map((x) => x.nodeId)).toEqual(['start', 'standard']);
    expect(verification).not.toHaveBeenCalled();
  });
});
