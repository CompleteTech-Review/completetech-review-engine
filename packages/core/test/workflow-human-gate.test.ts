import { describe, expect, it } from 'vitest';
import { startHumanGate, transitionHumanGate } from '../src/workflow-human-gate.js';

const node = {
  id: 'human-review',
  type: 'human' as const,
  dependsOn: ['start'],
  config: { requiredRole: 'repo_admin' as const, timeoutMs: 100 },
};
const signal = {
  runId: 'run-1',
  nodeId: node.id,
  roleCheck: { role: 'repo_admin' as const, allowed: true },
};
const start = () => startHumanGate('run-1', node, 1000);

describe('human gate', () => {
  it('waits and refuses unauthorized, wrong-role, and mismatched signals without changing state', () => {
    const pending = start();
    expect(pending.status).toBe('pending');
    for (const rejected of [
      { ...signal, roleCheck: { ...signal.roleCheck, allowed: false } },
      { ...signal, roleCheck: { role: 'org_owner_admin' as const, allowed: true } },
      { ...signal, runId: 'run-2' },
      { ...signal, nodeId: 'other' },
    ]) {
      expect(transitionHumanGate(pending, 1099, rejected)).toEqual(pending);
    }
  });

  it('completes on an eligible signal and ignores duplicate delivery', () => {
    const completed = transitionHumanGate(start(), 1099, signal);
    expect(completed.status).toBe('completed');
    expect(transitionHumanGate(completed, 1200, signal)).toEqual(completed);
  });

  it('times out at the deadline even for an eligible signal and cannot reopen', () => {
    const timedOut = transitionHumanGate(start(), 1100, signal);
    expect(timedOut.status).toBe('incomplete');
    expect(transitionHumanGate(timedOut, 1101, signal)).toEqual(timedOut);
    expect(transitionHumanGate(start(), 1100).status).toBe('incomplete');
  });

  it('does not accept signals replayed against a different run or node', () => {
    const otherRun = startHumanGate('run-2', node, 1000);
    const otherNode = startHumanGate('run-1', { ...node, id: 'other' }, 1000);
    expect(transitionHumanGate(otherRun, 1001, signal)).toEqual(otherRun);
    expect(transitionHumanGate(otherNode, 1001, signal)).toEqual(otherNode);
  });

  it('pins the configuration and rejects invalid or backwards time', () => {
    const mutable = { ...node, config: { ...node.config } };
    const pending = startHumanGate('run-1', mutable, 1000);
    mutable.config.timeoutMs = 1;
    expect(transitionHumanGate(pending, 1099, signal).status).toBe('completed');
    expect(() => transitionHumanGate(pending, 999, signal)).toThrow();
    expect(() => startHumanGate('', node, 1000)).toThrow();
    expect(() => startHumanGate('run-1', node, Number.MAX_SAFE_INTEGER)).toThrow();
    expect(() =>
      startHumanGate('run-1', { ...node, config: { ...node.config, timeoutMs: 0 } }, 1000),
    ).toThrow();
  });
});
