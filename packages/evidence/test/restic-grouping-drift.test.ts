import { describe, expect, it } from 'vitest';
import {
  RESTIC_GROUPING_DRIFT_VERSION,
  reviewResticGroupingDrift,
  type ResticGroupingDimension,
  type ResticGroupingDriftInput,
  type ResticGroupingPolicy,
  type ResticGroupingSetting,
} from '../src/restic-grouping-drift.js';

const explicit = (dimensions: readonly ResticGroupingDimension[]): ResticGroupingSetting => ({
  kind: 'explicit',
  dimensions,
});

const unknown: ResticGroupingSetting = { kind: 'unknown' };

const policy = (
  repository: string,
  policyId: string,
  grouping: ResticGroupingSetting,
  line: number,
  file = 'backup/restic-forget.yaml',
): ResticGroupingPolicy => ({
  repository,
  policyId,
  grouping,
  source: { file, line },
});

const run = (input: ResticGroupingDriftInput) => reviewResticGroupingDrift(input);

describe('reviewResticGroupingDrift', () => {
  it('reports removed and added host, path, and tag grouping dimensions with source references', () => {
    const report = run({
      base: {
        inventoryComplete: true,
        policies: [
          policy('repo-primary', 'app-daily', explicit(['host', 'paths']), 10, 'base/forget.yaml'),
          policy('repo-primary', 'db-weekly', explicit(['host', 'tags']), 20, 'base/forget.yaml'),
          policy('repo-primary', 'logs-monthly', explicit(['paths']), 30, 'base/forget.yaml'),
        ],
      },
      head: {
        inventoryComplete: true,
        policies: [
          policy('repo-primary', 'app-daily', explicit(['host', 'tags']), 12, 'head/forget.yaml'),
          policy('repo-primary', 'db-weekly', explicit(['host']), 22, 'head/forget.yaml'),
          policy(
            'repo-primary',
            'logs-monthly',
            explicit(['host', 'paths', 'tags']),
            32,
            'head/forget.yaml',
          ),
        ],
      },
    });

    expect(report.checkerVersion).toBe(RESTIC_GROUPING_DRIFT_VERSION);
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.comparisons).toEqual([
      {
        repository: 'repo-primary',
        policyId: 'app-daily',
        status: 'changed',
        baseDimensions: ['host', 'paths'],
        headDimensions: ['host', 'tags'],
        removedDimensions: ['paths'],
        addedDimensions: ['tags'],
        baseSource: { file: 'base/forget.yaml', line: 10 },
        headSource: { file: 'head/forget.yaml', line: 12 },
        uncertaintyReasons: [],
        evidenceLevel: 'model_inferred',
      },
      {
        repository: 'repo-primary',
        policyId: 'db-weekly',
        status: 'changed',
        baseDimensions: ['host', 'tags'],
        headDimensions: ['host'],
        removedDimensions: ['tags'],
        addedDimensions: [],
        baseSource: { file: 'base/forget.yaml', line: 20 },
        headSource: { file: 'head/forget.yaml', line: 22 },
        uncertaintyReasons: [],
        evidenceLevel: 'model_inferred',
      },
      {
        repository: 'repo-primary',
        policyId: 'logs-monthly',
        status: 'changed',
        baseDimensions: ['paths'],
        headDimensions: ['host', 'paths', 'tags'],
        removedDimensions: [],
        addedDimensions: ['host', 'tags'],
        baseSource: { file: 'base/forget.yaml', line: 30 },
        headSource: { file: 'head/forget.yaml', line: 32 },
        uncertaintyReasons: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(report.findings).toHaveLength(3);
    for (const finding of report.findings) {
      expect(finding.kind).toBe('changed');
      expect(finding.evidenceLevel).toBe('model_inferred');
      expect(finding.summary).not.toMatch(/will be deleted|recovery will|compliant/i);
    }
  });

  it('treats equivalent reordered and repeated grouping dimensions as unchanged', () => {
    const report = run({
      base: {
        inventoryComplete: true,
        policies: [
          policy('repo-primary', 'app', explicit(['tags', 'host', 'paths']), 5),
          policy('repo-primary', 'db', explicit(['host', 'host', 'tags']), 8),
        ],
      },
      head: {
        inventoryComplete: true,
        policies: [
          policy('repo-primary', 'app', explicit(['host', 'paths', 'tags']), 6),
          policy('repo-primary', 'db', explicit(['tags', 'host']), 9),
        ],
      },
    });

    expect(report.comparisons).toEqual([
      {
        repository: 'repo-primary',
        policyId: 'app',
        status: 'unchanged',
        baseDimensions: ['host', 'paths', 'tags'],
        headDimensions: ['host', 'paths', 'tags'],
        removedDimensions: [],
        addedDimensions: [],
        baseSource: { file: 'backup/restic-forget.yaml', line: 5 },
        headSource: { file: 'backup/restic-forget.yaml', line: 6 },
        uncertaintyReasons: [],
        evidenceLevel: 'model_inferred',
      },
      {
        repository: 'repo-primary',
        policyId: 'db',
        status: 'unchanged',
        baseDimensions: ['host', 'tags'],
        headDimensions: ['host', 'tags'],
        removedDimensions: [],
        addedDimensions: [],
        baseSource: { file: 'backup/restic-forget.yaml', line: 8 },
        headSource: { file: 'backup/restic-forget.yaml', line: 9 },
        uncertaintyReasons: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(report.findings).toEqual([]);
  });

  it('distinguishes intentionally empty grouping from unknown settings without inferring defaults', () => {
    const report = run({
      base: {
        inventoryComplete: true,
        policies: [
          policy('repo-a', 'empty-to-empty', explicit([]), 1),
          policy('repo-a', 'explicit-to-empty', explicit(['host', 'paths']), 2),
          policy('repo-a', 'empty-to-explicit', explicit([]), 3),
          policy('repo-a', 'empty-to-unknown', explicit([]), 4),
          policy('repo-a', 'unknown-to-explicit', unknown, 5),
          policy('repo-a', 'unknown-to-unknown', unknown, 6),
        ],
      },
      head: {
        inventoryComplete: true,
        policies: [
          policy('repo-a', 'empty-to-empty', explicit([]), 11),
          policy('repo-a', 'explicit-to-empty', explicit([]), 12),
          policy('repo-a', 'empty-to-explicit', explicit(['tags']), 13),
          policy('repo-a', 'empty-to-unknown', unknown, 14),
          policy('repo-a', 'unknown-to-explicit', explicit(['host', 'paths']), 15),
          policy('repo-a', 'unknown-to-unknown', unknown, 16),
        ],
      },
    });

    const byId = new Map(report.comparisons.map((item) => [item.policyId, item]));
    expect(byId.get('empty-to-empty')).toMatchObject({
      status: 'unchanged',
      baseDimensions: [],
      headDimensions: [],
      removedDimensions: [],
      addedDimensions: [],
      uncertaintyReasons: [],
    });
    expect(byId.get('explicit-to-empty')).toMatchObject({
      status: 'changed',
      baseDimensions: ['host', 'paths'],
      headDimensions: [],
      removedDimensions: ['host', 'paths'],
      addedDimensions: [],
      uncertaintyReasons: [],
    });
    expect(byId.get('empty-to-explicit')).toMatchObject({
      status: 'changed',
      baseDimensions: [],
      headDimensions: ['tags'],
      removedDimensions: [],
      addedDimensions: ['tags'],
      uncertaintyReasons: [],
    });
    expect(byId.get('empty-to-unknown')).toMatchObject({
      status: 'unknown',
      baseDimensions: [],
      removedDimensions: [],
      addedDimensions: [],
      uncertaintyReasons: ['unknown-head-grouping'],
    });
    expect(byId.get('empty-to-unknown')).not.toHaveProperty('headDimensions');
    expect(byId.get('unknown-to-explicit')).toMatchObject({
      status: 'unknown',
      headDimensions: ['host', 'paths'],
      removedDimensions: [],
      addedDimensions: [],
      uncertaintyReasons: ['unknown-base-grouping'],
    });
    expect(byId.get('unknown-to-explicit')).not.toHaveProperty('baseDimensions');
    expect(byId.get('unknown-to-unknown')).toMatchObject({
      status: 'unknown',
      removedDimensions: [],
      addedDimensions: [],
      uncertaintyReasons: ['unknown-base-grouping', 'unknown-head-grouping'],
    });
    expect(report.findings.map((f) => [f.policyId, f.kind])).toEqual([
      ['empty-to-explicit', 'changed'],
      ['empty-to-unknown', 'unknown'],
      ['explicit-to-empty', 'changed'],
      ['unknown-to-explicit', 'unknown'],
      ['unknown-to-unknown', 'unknown'],
    ]);
  });

  it('keeps identical policy names across different repositories independent', () => {
    const report = run({
      base: {
        inventoryComplete: true,
        policies: [
          policy('repo-alpha', 'daily', explicit(['host', 'paths']), 1),
          policy('repo-beta', 'daily', explicit(['host', 'paths']), 2),
        ],
      },
      head: {
        inventoryComplete: true,
        policies: [
          policy('repo-alpha', 'daily', explicit(['host']), 10),
          policy('repo-beta', 'daily', explicit(['paths', 'host']), 20),
        ],
      },
    });

    expect(report.comparisons.map((c) => [c.repository, c.policyId, c.status])).toEqual([
      ['repo-alpha', 'daily', 'changed'],
      ['repo-beta', 'daily', 'unchanged'],
    ]);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      repository: 'repo-alpha',
      policyId: 'daily',
      kind: 'changed',
      removedDimensions: ['paths'],
      addedDimensions: [],
    });
  });

  it('handles incomplete inventories without fabricating added or removed policies', () => {
    const incomplete = run({
      base: {
        inventoryComplete: false,
        policies: [
          policy('repo-a', 'both-explicit', explicit(['host']), 1),
          policy('repo-a', 'only-base', explicit(['paths']), 2),
        ],
      },
      head: {
        inventoryComplete: false,
        policies: [
          policy('repo-a', 'both-explicit', explicit(['host', 'tags']), 10),
          policy('repo-a', 'only-head', explicit(['tags']), 20),
        ],
      },
    });

    const byId = new Map(incomplete.comparisons.map((c) => [c.policyId, c]));
    expect(byId.get('both-explicit')).toMatchObject({
      status: 'changed',
      removedDimensions: [],
      addedDimensions: ['tags'],
      uncertaintyReasons: [],
    });
    expect(byId.get('only-base')).toMatchObject({
      status: 'unknown',
      baseDimensions: ['paths'],
      uncertaintyReasons: ['incomplete-head-inventory', 'missing-from-incomplete-head'],
    });
    expect(byId.get('only-head')).toMatchObject({
      status: 'unknown',
      headDimensions: ['tags'],
      uncertaintyReasons: ['incomplete-base-inventory', 'missing-from-incomplete-base'],
    });

    const complete = run({
      base: {
        inventoryComplete: true,
        policies: [policy('repo-a', 'only-base', explicit(['paths']), 2)],
      },
      head: {
        inventoryComplete: true,
        policies: [policy('repo-a', 'only-head', explicit(['tags']), 20)],
      },
    });
    expect(complete.comparisons.map((c) => [c.policyId, c.status, c.uncertaintyReasons])).toEqual([
      ['only-base', 'removed', []],
      ['only-head', 'added', []],
    ]);
  });

  it('produces stable sorted output regardless of input order and does not mutate input', () => {
    const inputA: ResticGroupingDriftInput = {
      base: {
        inventoryComplete: true,
        policies: [
          policy('repo-z', 'p2', explicit(['tags', 'host']), 9),
          policy('repo-a', 'p2', explicit(['paths']), 3),
          policy('repo-a', 'p1', explicit(['host', 'paths']), 1),
        ],
      },
      head: {
        inventoryComplete: true,
        policies: [
          policy('repo-a', 'p1', explicit(['paths', 'host']), 2),
          policy('repo-z', 'p2', explicit(['host']), 10),
          policy('repo-a', 'p2', explicit(['tags']), 4),
        ],
      },
    };
    const inputB: ResticGroupingDriftInput = {
      base: {
        inventoryComplete: true,
        policies: [...inputA.base.policies].reverse(),
      },
      head: {
        inventoryComplete: true,
        policies: [...inputA.head.policies].reverse(),
      },
    };
    const snapshot = structuredClone(inputA);
    const reportA = run(inputA);
    const reportB = run(inputB);

    expect(reportA).toEqual(reportB);
    expect(reportA.comparisons.map((c) => `${c.repository}/${c.policyId}`)).toEqual([
      'repo-a/p1',
      'repo-a/p2',
      'repo-z/p2',
    ]);
    expect(inputA).toEqual(snapshot);
  });

  it('rejects duplicate policies, repository URLs, invalid dimensions, and malformed inputs without echoing values', () => {
    const badInputs: unknown[] = [
      null,
      [],
      {
        base: { inventoryComplete: 'yes', policies: [] },
        head: { inventoryComplete: true, policies: [] },
      },
      {
        base: {
          inventoryComplete: true,
          policies: [
            policy('repo-a', 'dup', explicit(['host']), 1),
            policy('repo-a', 'dup', explicit(['tags']), 2),
          ],
        },
        head: { inventoryComplete: true, policies: [] },
      },
      {
        base: { inventoryComplete: true, policies: [] },
        head: {
          inventoryComplete: true,
          policies: [
            policy('repo-a', 'dup', explicit(['host']), 1),
            policy('repo-a', 'dup', explicit(['host']), 1),
          ],
        },
      },
      {
        base: {
          inventoryComplete: true,
          policies: [policy('s3://secret-bucket/restic', 'p1', explicit(['host']), 1)],
        },
        head: { inventoryComplete: true, policies: [] },
      },
      {
        base: {
          inventoryComplete: true,
          policies: [policy('https://backup.internal/repo', 'p1', explicit(['host']), 1)],
        },
        head: { inventoryComplete: true, policies: [] },
      },
      {
        base: {
          inventoryComplete: true,
          policies: [policy('sftp:user@host:/srv/repo', 'p1', explicit(['host']), 1)],
        },
        head: { inventoryComplete: true, policies: [] },
      },
      {
        base: {
          inventoryComplete: true,
          policies: [
            {
              repository: 'repo-a',
              policyId: 'p1',
              grouping: { kind: 'explicit', dimensions: ['hostname'] },
              source: { file: 'backup/restic.yaml', line: 1 },
            },
          ],
        },
        head: { inventoryComplete: true, policies: [] },
      },
      {
        base: {
          inventoryComplete: true,
          policies: [
            {
              repository: 'repo-a',
              policyId: 'p1',
              grouping: { kind: 'default' },
              source: { file: 'backup/restic.yaml', line: 1 },
            },
          ],
        },
        head: { inventoryComplete: true, policies: [] },
      },
      {
        base: {
          inventoryComplete: true,
          policies: [policy('repo-a', 'p1', explicit(['host']), 0)],
        },
        head: { inventoryComplete: true, policies: [] },
      },
      {
        base: {
          inventoryComplete: true,
          policies: [policy('repo-a', 'p1', explicit(['host']), 1, 'https://example.com/a.yaml')],
        },
        head: { inventoryComplete: true, policies: [] },
      },
      {
        base: {
          inventoryComplete: true,
          policies: Array(1001)
            .fill(null)
            .map((_, idx) => policy('repo-a', `p-${idx}`, explicit(['host']), idx + 1)),
        },
        head: { inventoryComplete: true, policies: [] },
      },
    ];

    // Sparse array check
    const sparse: unknown[] = [];
    sparse.length = 1;
    badInputs.push({
      base: { inventoryComplete: true, policies: sparse },
      head: { inventoryComplete: true, policies: [] },
    });

    for (const bad of badInputs) {
      expect(() => reviewResticGroupingDrift(bad as ResticGroupingDriftInput)).toThrowError(
        /^invalid normalized input$/,
      );
    }
  });
});
