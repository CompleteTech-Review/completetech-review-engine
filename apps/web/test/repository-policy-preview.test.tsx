import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import RepositoryPolicyPreview from '../app/dashboard-preview/repository-policy';

describe('repository policy example', () => {
  it('identifies the example and displays each setting with its source and inherited constraint', () => {
    const html = renderToStaticMarkup(<RepositoryPolicyPreview />);
    expect(html).toContain('Example repository policy');
    expect(html).toContain('Example data only');
    for (const label of ['Agents', 'Models', 'Preset', 'Risk level', 'Budget', 'Threshold']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('Base file');
    expect(html).toContain('Server');
    expect(html).toContain('Inherited constraint');
    expect(html).toContain('Security agent is mandatory');
    expect(html).toContain('At most 20 review units');
    expect(html).toContain('Example policy change');
    expect(html).toContain('Added agents: performance');
    expect(html).toContain('Removed agents: reliability');
    expect(html).toContain('Blocked: mandatoryAgents');
  });
});
