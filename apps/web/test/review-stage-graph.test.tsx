import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ReviewPage from '../app/dashboard-preview/review/page';
import { ReviewHeads, StageGraph, type Stage } from '../app/dashboard-preview/review/stage-graph';

const stages: Stage[] = [
  { id: 'start', name: 'Trigger', dependsOn: [], status: 'completed' },
  { id: 'security', name: 'Security', dependsOn: ['start'], status: 'running' },
  { id: 'quality', name: 'Quality', dependsOn: ['start'], status: 'pending' },
  { id: 'verify', name: 'Verify', dependsOn: ['security', 'quality'], status: 'blocked' },
  { id: 'publish', name: 'Publish', dependsOn: ['verify'] },
];

describe('review stage graph', () => {
  it('renders every stage, its state and explicit dependencies for fan-out and join', () => {
    const html = renderToStaticMarkup(<StageGraph stages={stages} />);
    expect(html).toContain('Trigger');
    expect(html).toContain('Completed');
    expect(html).toContain('Security');
    expect(html).toContain('Running');
    expect(html).toContain('Quality');
    expect(html).toContain('Pending');
    expect(html).toContain('Verify');
    expect(html).toContain('Blocked');
    expect(html).toContain('Publish');
    expect(html).toContain('No result');
    expect(html.match(/Depends on: Trigger \(start\)/g)).toHaveLength(2);
    expect(html).toContain('Depends on: Security (security), Quality (quality)');
    expect(html).toContain('No dependencies');
  });

  it('identifies an unavailable dependency without inventing a stage', () => {
    const html = renderToStaticMarkup(
      <StageGraph stages={[{ id: 'a', name: 'A', dependsOn: ['missing'] }]} />,
    );
    expect(html).toContain('Unknown stage (missing)');
    expect(html).toContain('No result');
  });

  it('explains an empty fixture', () => {
    expect(renderToStaticMarkup(<StageGraph stages={[]} />)).toContain(
      'No workflow stages in this example.',
    );
  });

  it('distinguishes matching heads from stale results', () => {
    const current = renderToStaticMarkup(<ReviewHeads current="abc" reviewed="abc" />);
    expect(current).toContain('Results match current head');
    expect(current).not.toContain('Stale results');
    expect(renderToStaticMarkup(<ReviewHeads current="abc" reviewed="def" />)).toContain(
      'Stale results',
    );
  });

  it('labels differing heads and their results stale on the preview page', () => {
    const html = renderToStaticMarkup(<ReviewPage />);
    expect(html).toContain('Example data only');
    expect(html).toContain('Current head');
    expect(html).toContain('Reviewed head');
    expect(html).toContain('Stale');
    expect(html).toContain('Workflow stages');
  });
});
