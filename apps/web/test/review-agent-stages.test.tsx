import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentStages, type AgentStatus } from '../app/dashboard-preview/review/agent-stages';

const statuses: [AgentStatus, string][] = [
  ['pending', 'Pending'],
  ['queued', 'Queued'],
  ['running', 'Running'],
  ['verifying', 'Verifying'],
  ['awaiting_developer', 'Awaiting developer'],
  ['completed', 'Completed'],
  ['skipped', 'Skipped'],
  ['failed', 'Failed'],
  ['blocked', 'Blocked'],
];

describe('agent stages', () => {
  it.each(statuses)('announces %s as readable text', (status, label) => {
    const html = renderToStaticMarkup(
      <AgentStages agent={{ name: 'Security', status, steps: [] }} />,
    );
    expect(html).toContain(`role="status"`);
    expect(html).toContain(`Security: ${label}`);
    expect(html).toContain('No model steps yet.');
    expect(html).toContain('Findings</dt><dd>Not available</dd>');
    expect(html).toContain('Unresolved</dt><dd>Not available</dd>');
    expect(html).toContain('Severity counts not available.');
  });

  it('shows zero separately from missing values and reports partial step data', () => {
    const html = renderToStaticMarkup(
      <AgentStages
        agent={{
          name: 'Security',
          status: 'running',
          findingCount: 0,
          unresolvedCount: 0,
          severityCounts: { blocker: 0, high: 2 },
          steps: [{ id: 'one', model: 'Model A', findingCount: 0, elapsedMs: 0, costUsd: 0 }],
        }}
      />,
    );
    expect(html).toContain('Findings</dt><dd>0</dd>');
    expect(html).toContain('Unresolved</dt><dd>0</dd>');
    expect(html).toContain('Blocker</dt><dd>0</dd>');
    expect(html).toContain('High</dt><dd>2</dd>');
    expect(html).toContain('Medium</dt><dd>Not available</dd>');
    expect(html).toContain('Context mode</dt><dd>Not available</dd>');
    expect(html).toContain('Vote</dt><dd>Not available</dd>');
    expect(html).toContain('Elapsed</dt><dd>0 ms</dd>');
    expect(html).toContain('Cost</dt><dd>$0.00</dd>');
  });

  it('renders one ordered entry per model step with its own vote', () => {
    const html = renderToStaticMarkup(
      <AgentStages
        agent={{
          name: 'Review',
          status: 'completed',
          findingCount: 3,
          unresolvedCount: 1,
          steps: [
            {
              id: 'a',
              model: 'Model A',
              contextMode: 'fresh',
              findingCount: 2,
              vote: 'agree',
              elapsedMs: 1200,
              costUsd: 0.125,
            },
            {
              id: 'b',
              model: 'Model B',
              contextMode: 'continued',
              findingCount: 1,
              vote: 'disagree',
              elapsedMs: 500,
              costUsd: 0.04,
            },
          ],
        }}
      />,
    );
    expect(html).toContain('<ol');
    expect(html.match(/<li/g) ?? []).toHaveLength(2);
    expect(html).toMatch(
      /Model A[\s\S]*fresh[\s\S]*2[\s\S]*agree[\s\S]*1200 ms[\s\S]*\$0\.125[\s\S]*Model B[\s\S]*continued[\s\S]*1[\s\S]*disagree[\s\S]*500 ms[\s\S]*\$0\.04/,
    );
  });
});
