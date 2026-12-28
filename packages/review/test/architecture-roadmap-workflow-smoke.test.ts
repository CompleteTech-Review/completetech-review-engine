import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  runArchitectureRoadmapSmoke,
  type SmokeInput,
} from '../src/architecture-roadmap-workflow-smoke.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-architecture-roadmap-v1.json', import.meta.url),
    'utf8',
  ),
);
const fixture = (changed = false): SmokeInput => ({
  document,
  change: {
    id: 'change-1',
    description: changed ? 'Split the billing service' : 'Keep the billing service boundary',
  },
  projectRecords: [
    {
      id: 'issue-1',
      changeId: 'change-1',
      kind: 'issue',
      text: 'Billing must retain its audit trail',
    },
    {
      id: 'roadmap-1',
      changeId: 'change-1',
      kind: 'roadmap',
      text: 'Billing isolation is planned',
    },
    { id: 'other-1', changeId: 'change-2', kind: 'issue', text: 'Unrelated secret fixture' },
  ],
});

describe('architecture roadmap smoke', () => {
  for (const changed of [false, true]) {
    it(`runs the versioned example on the ${changed ? 'changed' : 'clean'} design`, async () => {
      const arch = vi.fn(async (input) => ({
        summary: `architecture: ${input.change.description}`,
      }));
      const spec = vi.fn(async (input) => ({ summary: `requirements: ${input.evidence[0].text}` }));
      const result = await runArchitectureRoadmapSmoke(fixture(changed), {
        archGuard: arch,
        specTrace: spec,
      });
      expect(arch).toHaveBeenCalledOnce();
      expect(spec).toHaveBeenCalledOnce();
      expect(arch.mock.calls[0]![0]).toEqual(spec.mock.calls[0]![0]);
      expect(arch.mock.calls[0]![0].evidence.map((e: { id: string }) => e.id)).toEqual([
        'issue-1',
        'roadmap-1',
      ]);
      expect(result.outcome).toBe('completed');
      expect(result.trace.slice(0, 3)).toEqual(['start', 'project-evidence', 'parallel']);
      expect(result.trace.slice(3, 5).sort()).toEqual(['arch-guard', 'spec-trace']);
      expect(result.trace.slice(5)).toEqual(['join', 'finish']);
      expect(result.joined).toEqual([
        {
          specialist: 'arch-guard',
          evidenceIds: ['issue-1', 'roadmap-1'],
          summary: `architecture: ${fixture(changed).change.description}`,
        },
        {
          specialist: 'spec-trace',
          evidenceIds: ['issue-1', 'roadmap-1'],
          summary: 'requirements: Billing must retain its audit trail',
        },
      ]);
      expect(result.graph.completed).toHaveLength(7);
      expect(result.graph.prevented).toEqual([]);
    });
  }
  for (const first of ['archGuard', 'specTrace'] as const) {
    it(`joins after ${first} completes first`, async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const immediate = async () => {
        release();
        return { summary: 'first' };
      };
      const delayed = async () => {
        await gate;
        return { summary: 'second' };
      };
      const result = await runArchitectureRoadmapSmoke(fixture(), {
        archGuard: first === 'archGuard' ? immediate : delayed,
        specTrace: first === 'specTrace' ? immediate : delayed,
      });
      expect(result.trace.slice(3, 5)).toEqual(
        first === 'archGuard' ? ['arch-guard', 'spec-trace'] : ['spec-trace', 'arch-guard'],
      );
      expect(result.trace.slice(-2)).toEqual(['join', 'finish']);
    });
  }
  for (const failed of ['archGuard', 'specTrace'] as const) {
    it(`prevents the join and finish when ${failed} fails`, async () => {
      const fail = async () => {
        throw new Error('fixture failure');
      };
      const pass = async () => ({ summary: 'ok' });
      const result = await runArchitectureRoadmapSmoke(fixture(), {
        archGuard: failed === 'archGuard' ? fail : pass,
        specTrace: failed === 'specTrace' ? fail : pass,
      });
      expect(result.outcome).toBe('failed');
      expect(result.graph.prevented).toEqual(['finish', 'join']);
      expect(result.trace).not.toContain('join');
      expect(result.trace).not.toContain('finish');
      expect(result.joined).toBeUndefined();
    });
  }
  it('refuses missing linked evidence before invoking specialists', async () => {
    const input = fixture();
    input.projectRecords = input.projectRecords.filter(
      (record) => record.changeId !== input.change.id,
    );
    const handler = vi.fn(async () => ({ summary: 'unused' }));
    const result = await runArchitectureRoadmapSmoke(input, {
      archGuard: handler,
      specTrace: handler,
    });
    expect(handler).not.toHaveBeenCalled();
    expect(result.outcome).toBe('failed');
    expect(result.trace).toEqual(['start', 'project-evidence']);
    expect(result.graph.prevented).toEqual([
      'arch-guard',
      'finish',
      'join',
      'parallel',
      'spec-trace',
    ]);
  });
  it('isolates handler inputs and fails an invalid specialist response', async () => {
    const input = fixture();
    const observed = vi.fn(async (value) => ({ summary: value.evidence[0].text }));
    const mutate = async (value: { evidence: { text: string }[] }) => {
      value.evidence[0]!.text = 'changed by handler';
      return { summary: '' };
    };
    const result = await runArchitectureRoadmapSmoke(input, {
      archGuard: mutate,
      specTrace: observed,
    });
    expect(observed.mock.calls[0]![0].evidence[0].text).toBe('Billing must retain its audit trail');
    expect(input.projectRecords[0]!.text).toBe('Billing must retain its audit trail');
    expect(result.ledger.records).toContainEqual({ nodeId: 'arch-guard', status: 'failed' });
    expect(result.graph.prevented).toEqual(['finish', 'join']);
    expect(result.outcome).toBe('failed');
  });
  it('rejects altered graph and oversized inputs before invoking handlers', async () => {
    const handler = vi.fn(async () => ({ summary: 'unused' }));
    const altered = structuredClone(fixture());
    (altered.document as { key: string }).key = 'different';
    await expect(
      runArchitectureRoadmapSmoke(altered, { archGuard: handler, specTrace: handler }),
    ).rejects.toThrow();
    const large = fixture();
    large.projectRecords[0]!.text = 'x'.repeat(2001);
    await expect(
      runArchitectureRoadmapSmoke(large, { archGuard: handler, specTrace: handler }),
    ).rejects.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });
});
