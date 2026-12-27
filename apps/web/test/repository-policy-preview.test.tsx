import { JSDOM } from 'jsdom';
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
  });

  it('pairs each policy change proposal with its own heading, description, and outcome', () => {
    const html = renderToStaticMarkup(<RepositoryPolicyPreview />);
    const { document } = new JSDOM(html).window;
    const root = document.querySelector('section[aria-labelledby="example-policy-heading"]');
    expect(root).not.toBeNull();

    const proposals = Array.from(root?.querySelectorAll(':scope > section[aria-labelledby]') ?? []);
    expect(proposals).toHaveLength(2);

    const [allowedSection, blockedSection] = proposals;
    const allowedHeading = allowedSection?.querySelector('h3');
    expect(allowedHeading?.id).toBe(allowedSection?.getAttribute('aria-labelledby'));
    expect(allowedHeading?.textContent).toBe('Example allowed policy change');
    const allowedText = allowedSection?.textContent ?? '';
    expect(allowedText).toContain(
      'Replace reliability with performance while retaining the mandatory security agent.',
    );
    expect(allowedText).toContain('Allowed');
    expect(allowedText).toContain('Added agents: performance');
    expect(allowedText).toContain('Removed agents: reliability');
    expect(allowedText).not.toContain('Blocked');

    const blockedHeading = blockedSection?.querySelector('h3');
    expect(blockedHeading?.id).toBe(blockedSection?.getAttribute('aria-labelledby'));
    expect(blockedHeading?.textContent).toBe('Example blocked policy change');
    const blockedText = blockedSection?.textContent ?? '';
    expect(blockedText).toContain('performance only');
    expect(blockedText).toContain('removing the mandatory security agent');
    expect(blockedText).toContain('rejects removing security');
    expect(blockedText).toContain('Blocked: mandatoryAgents');
    expect(blockedText).not.toContain('Allowed');
    expect(blockedText).not.toContain('Added agents:');
    expect(blockedText).not.toContain('Removed agents:');
  });
});
