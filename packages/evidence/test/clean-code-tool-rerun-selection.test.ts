import { describe, expect, it } from 'vitest';
import {
  selectCleanCodeToolReruns,
  type CleanCodeExecutionDelivery,
  type CleanCodeExecutionExpectation,
} from '../src/clean-code-tool-rerun-selection.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const sarif = (toolName: string, marker: string) =>
  Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: toolName, version: '1' } }, results: [] }],
      marker,
    }),
  );
const report = (toolName: string, marker: string, overrides: Record<string, unknown> = {}) => ({
  ...scope,
  provenance: { toolName, toolVersion: '1', tier: 1 as const },
  content: sarif(toolName, marker),
  ...overrides,
});
const delivery = (
  executionId: string,
  artifactId: string,
  toolName: string,
  marker: string,
  reportOverrides: Record<string, unknown> = {},
): CleanCodeExecutionDelivery => ({
  executionId,
  artifactId,
  report: report(toolName, marker, reportOverrides) as CleanCodeExecutionDelivery['report'],
});

const selectedExecutions = [
  { toolName: 'clippy', executionId: 'clippy-new' },
  { toolName: 'golangci-lint', executionId: 'go-stable' },
] as const;
const expectations: CleanCodeExecutionExpectation[] = [
  { toolName: 'clippy', executionId: 'clippy-new', artifactId: 'shared-label', toolVersion: '1' },
  {
    toolName: 'golangci-lint',
    executionId: 'go-stable',
    artifactId: 'go-report',
    toolVersion: '1',
  },
];

const run = (deliveries: CleanCodeExecutionDelivery[]) =>
  selectCleanCodeToolReruns({ scope, selectedExecutions, expectations, deliveries });

describe('CleanCode tool rerun selection', () => {
  it('selects the Clippy rerun while retaining unchanged golangci-lint evidence', () => {
    const result = run([
      delivery('clippy-old', 'shared-label', 'clippy', 'old'),
      delivery('clippy-new', 'shared-label', 'clippy', 'new'),
      delivery('go-stable', 'go-report', 'golangci-lint', 'go'),
    ]);
    expect(result.complete).toBe(true);
    expect(result.admittedCount).toBe(2);
    expect(
      result.admittedReports.map(({ toolName, executionId, artifactId }) => [
        toolName,
        executionId,
        artifactId,
      ]),
    ).toEqual([
      ['clippy', 'clippy-new', 'shared-label'],
      ['golangci-lint', 'go-stable', 'go-report'],
    ]);
    expect(result.reports.every((item) => item.evidenceLevel === 'static_tool')).toBe(true);
  });

  it('does not let a prior execution fill a missing selected artifact with the same label', () => {
    const result = selectCleanCodeToolReruns({
      scope,
      selectedExecutions: [{ toolName: 'clippy', executionId: 'new' }],
      expectations: [
        { toolName: 'clippy', executionId: 'new', artifactId: 'same', toolVersion: '1' },
      ],
      deliveries: [delivery('old', 'same', 'clippy', 'old')],
    });
    expect(result.complete).toBe(false);
    expect(result.missingArtifactIds).toEqual(['same']);
    expect(result.admittedCount).toBe(0);
  });

  it('rejects stale head and tool driver mismatches', () => {
    const stale = run([
      delivery('clippy-new', 'shared-label', 'clippy', 'stale', { headSha: 'b'.repeat(40) }),
      delivery('go-stable', 'go-report', 'golangci-lint', 'go'),
    ]);
    expect(stale.complete).toBe(false);
    expect(stale.issues).toContainEqual({ code: 'mismatched', artifactId: 'shared-label' });

    expect(() =>
      run([
        delivery('clippy-new', 'shared-label', 'clippy', 'wrong-driver', {
          content: sarif('golangci-lint', 'wrong-driver'),
        }),
        delivery('go-stable', 'go-report', 'golangci-lint', 'go'),
      ]),
    ).toThrow('invalid_provenance');
  });

  it('reports unexpected tools or artifacts and leaves incomplete selected sets incomplete', () => {
    const unexpected = run([
      delivery('clippy-new', 'shared-label', 'clippy', 'ok'),
      delivery('clippy-new', 'extra', 'clippy', 'unexpected'),
      delivery('go-stable', 'go-report', 'golangci-lint', 'go'),
    ]);
    expect(unexpected.complete).toBe(false);
    expect(unexpected.issues).toContainEqual({ code: 'unexpected', artifactId: 'extra' });

    const incomplete = run([delivery('clippy-new', 'shared-label', 'clippy', 'only-clippy')]);
    expect(incomplete.complete).toBe(false);
    expect(incomplete.missingArtifactIds).toContain('go-report');
  });

  it('produces the same selection regardless of delivery order', () => {
    const deliveries = [
      delivery('go-stable', 'go-report', 'golangci-lint', 'go'),
      delivery('clippy-new', 'shared-label', 'clippy', 'new'),
      delivery('clippy-old', 'shared-label', 'clippy', 'old'),
    ];
    expect(run(deliveries)).toEqual(run([...deliveries].reverse()));
  });
});
