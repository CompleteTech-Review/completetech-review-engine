import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  FusionMemberCards,
  type FusionMemberRecordView,
} from '../app/dashboard-preview/review/fusion-member-cards';

describe('fusion member cards', () => {
  it('keeps splitter record order, owners, coincident findings, and explicit outcomes', () => {
    const records: FusionMemberRecordView[] = [
      {
        agentId: 'zeta',
        status: 'success',
        findings: [
          { file: 'src/shared.ts', line: 12 },
          { file: 'src/shared.ts', line: 12 },
        ],
        count: 2,
      },
      { agentId: 'alpha', status: 'success', findings: [], count: 0 },
      { agentId: 'beta', status: 'failed', findings: [], count: 0 },
      { agentId: 'gamma', status: 'missing', findings: [], count: 0 },
    ];

    const html = renderToStaticMarkup(<FusionMemberCards records={records} />);

    expect(html.indexOf('zeta')).toBeLessThan(html.indexOf('alpha'));
    expect(html.indexOf('alpha')).toBeLessThan(html.indexOf('beta'));
    expect(html.indexOf('beta')).toBeLessThan(html.indexOf('gamma'));
    expect(html.match(/<article/g) ?? []).toHaveLength(4);
    expect(html).toContain('Findings</dt><dd>2</dd>');
    expect(html).toContain('Findings</dt><dd>0</dd>');
    expect(html.match(/Findings<\/dt><dd>Not available<\/dd>/g) ?? []).toHaveLength(2);
    expect(html.match(/Unresolved<\/dt><dd>Not available<\/dd>/g) ?? []).toHaveLength(2);
    expect(html.match(/src\/shared\.ts:12/g) ?? []).toHaveLength(2);
    expect(html).toContain('Completed successfully with zero findings.');
    expect(html).toContain('Member work failed; no clean result is available.');
    expect(html).toContain('No response received; result is unknown.');
    expect(html).toContain('gamma: Blocked');
  });
});
