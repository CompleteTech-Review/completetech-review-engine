import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import RepositoryPolicyPreview, {
  PolicyComparison,
} from '../app/dashboard-preview/repository-policy';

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

  it('labels comparison columns and explains retained file and inherited constraints in their rows', () => {
    const { document } = new JSDOM(renderToStaticMarkup(<RepositoryPolicyPreview />)).window;
    const table = document.querySelector('table');
    expect(table?.caption?.textContent).toContain('Thresholds and mandatory agents');
    expect(table?.caption?.textContent).toContain('file-7');
    expect(table?.caption?.textContent).toContain('override-3');
    expect(
      Array.from(table!.querySelectorAll('thead th[scope="col"]'), (th) => th.textContent),
    ).toEqual([
      'Setting',
      'Inherited constraint',
      'Base file',
      'Attempted server override',
      'Effective value',
      'Source',
      'Resolution',
    ]);
    const rows = Array.from(table!.querySelectorAll('tbody tr'));
    expect(rows).toHaveLength(9);
    const cells = Object.fromEntries(
      rows.map((row) => [
        row.querySelector('th[scope="row"]')?.textContent,
        Array.from(row.querySelectorAll('td'), (cell) => cell.textContent),
      ]),
    );
    expect(cells['Minimum confidence']).toEqual([
      'At least 0.7',
      '0.8',
      '0.75',
      '0.8',
      'Base file',
      expect.stringMatching(/Rejected.*retained/i),
    ]);
    expect(cells['Verifier required']).toEqual([
      'Yes',
      'Not set',
      'No',
      'Yes',
      'Organization',
      expect.stringMatching(/Rejected.*retained/i),
    ]);
    expect(cells['Budget']).toEqual([
      'At most 20 review units',
      '12 review units',
      '10 review units',
      '10 review units',
      'Server',
      expect.stringContaining('Accepted'),
    ]);
    expect(cells['Agents']).toEqual([
      'Security agent is mandatory',
      'security, reliability',
      'audit',
      'security, reliability, audit',
      'Base file + Server',
      expect.stringContaining('mandatory agents'),
    ]);
    expect(cells['Minimum severity']).toEqual([
      'At least high',
      'blocker',
      'Not set',
      'blocker',
      'Base file',
      'No override proposed.',
    ]);
    expect(cells['Maximum inline comments']).toEqual([
      'At most 10',
      '5',
      '5',
      '5',
      'Server',
      'Accepted. Matches the base value.',
    ]);
    expect(cells['Allowed providers']).toEqual([
      'alpha, beta',
      'Not set',
      'alpha',
      'alpha',
      'Server',
      'Accepted.',
    ]);
    expect(cells['Data isolation required']).toEqual([
      'Yes',
      'Not set',
      'Not set',
      'Yes',
      'Platform',
      'No override proposed.',
    ]);
    expect(cells['Minimum evidence level']).toEqual([
      'At least static tool',
      'Not set',
      'Not set',
      'static tool',
      'Default',
      'No override proposed.',
    ]);
    expect(document.querySelector('form, button, input, select, textarea')).toBeNull();

    const illustrations = document.querySelectorAll('table')[1];
    expect(illustrations?.caption?.textContent).toContain(
      'Illustrative settings outside the resolver',
    );
    expect(
      Array.from(illustrations!.querySelectorAll('th[scope="row"]'), (th) => th.textContent),
    ).toEqual(['Models', 'Preset', 'Risk level']);
  });

  it('shows only a fixed message when an override contains an unsupported field', () => {
    const override = { agents: ['audit'], 'invalid-example-key': 'private-example-value' };
    const html = renderToStaticMarkup(
      <PolicyComparison
        file={{ schemaVersion: 1 }}
        inherited={[]}
        baseVersion="file-1"
        override={override}
        overrideVersion="override-1"
      />,
    );
    expect(new JSDOM(html).window.document.body.textContent).toBe(
      'Example policy comparison unavailable.',
    );
    expect(html).not.toMatch(/table|invalid-example-key|private-example-value|Zod|unrecognized/i);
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
