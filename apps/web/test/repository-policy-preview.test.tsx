import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PolicyLayer } from '@ctr/core';
import RepositoryPolicyPreview from '../app/dashboard-preview/repository-policy';
import {
  createRepositoryPolicyExample,
  exampleInheritedPolicy,
} from '../app/dashboard-preview/policy-settings';

describe('repository policy example', () => {
  it('derives effective values and their source from the inherited resolver fixture', () => {
    const html = renderToStaticMarkup(<RepositoryPolicyPreview />);
    expect(html).toContain('Example repository policy');
    expect(html).toContain('Example data only');
    expect(html).toContain('File limit');
    expect(html).toContain('12 changed files');
    expect(html).toContain('Example fixture limit: at most 20 changed files');
    expect(html).toContain('Security');
    expect(html).toContain('approved-provider');
    expect(html).toContain('Required');
    expect(html).toContain('Organization policy');
    expect(html).toContain('Repository file');
    expect(html).toContain('12 review units');
    expect(html).toContain('0.8 confidence');
  });

  it('uses the same changed inherited fixture for the table and both previews', () => {
    const inherited: readonly PolicyLayer[] = [
      {
        ...exampleInheritedPolicy[0]!,
        values: { ...exampleInheritedPolicy[0]!.values, mandatoryAgents: ['security', 'privacy'] },
      },
    ];
    const model = createRepositoryPolicyExample(inherited);
    const html = renderToStaticMarkup(<RepositoryPolicyPreview inherited={inherited} />);
    const { document } = new JSDOM(html).window;
    const agentsRow = Array.from(document.querySelectorAll('tbody tr')).find((row) =>
      row.querySelector('th')?.textContent?.includes('Agents'),
    );
    expect(agentsRow?.textContent).toContain('security, privacy');
    expect(model.effectiveValues.mandatoryAgents).toEqual(['security', 'privacy']);
    expect(model.previews[0]?.preview).toEqual({
      allowed: true,
      addedAgents: ['performance'],
      removedAgents: [],
    });
    expect(model.previews[1]?.preview).toEqual({ allowed: false, field: 'mandatoryAgents' });
    expect(html).toContain('Current effective agents remain: security, privacy');
    expect(html).toContain('Current effective budget remains: 12 review units');
  });

  it('pairs each proposal with its own description and outcome', () => {
    const html = renderToStaticMarkup(<RepositoryPolicyPreview />);
    const { document } = new JSDOM(html).window;
    const root = document.querySelector('section[aria-labelledby="example-policy-heading"]');
    const proposals = Array.from(root?.querySelectorAll(':scope > section[aria-labelledby]') ?? []);
    expect(proposals).toHaveLength(2);
    expect(proposals[0]?.textContent).toContain('Added agents: performance');
    expect(proposals[0]?.textContent).toContain('Removed agents: None');
    expect(proposals[1]?.textContent).toContain('Remove the mandatory security agent');
    expect(proposals[1]?.textContent).toContain('Blocked: mandatoryAgents');
    expect(proposals[1]?.textContent).toContain('Current effective agents remain: security');
    expect(proposals[1]?.textContent).toContain(
      'Current effective budget remains: 12 review units',
    );
  });
});
