import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FindingSchema, splitFusionResults } from '@ctr/core';
import {
  FusionMemberCards,
  type FusionMemberRecordView,
} from '../app/dashboard-preview/review/fusion-member-cards';

const headSha = 'a'.repeat(40);

function finding(id: string, agentId: string, file: string, line: number) {
  return FindingSchema.parse({
    id,
    fingerprint: `fingerprint-${id}`,
    agentId,
    title: `${id} title`,
    body: `${id} body`,
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.9,
    file,
    line,
    status: 'open',
    headSha,
  });
}

const windows: JSDOM[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  for (const window of windows.splice(0)) window.window.close();
});

describe('fusion splitter to member cards roundtrip', () => {
  it('renders ordered owners and outcomes from reordered result envelopes, then removes stale owners', () => {
    const sharedFile = 'src/shared.ts';
    const records = splitFusionResults({
      members: ['zeta', 'alpha', 'empty', 'failed', 'omitted'],
      headSha,
      results: [
        { agentId: 'failed', status: 'failed' },
        { agentId: 'empty', status: 'success' },
        { agentId: 'alpha', status: 'success' },
        { agentId: 'zeta', status: 'success' },
      ],
      findings: [
        { owner: 'alpha', finding: finding('f-alpha', 'alpha', sharedFile, 12) },
        { owner: 'zeta', finding: finding('f-zeta', 'zeta', sharedFile, 12) },
        { owner: 'zeta', finding: finding('f-zeta-2', 'zeta', 'src/other.ts', 29) },
      ],
    });

    const dom = new JSDOM('<!doctype html><div id="root"></div>');
    windows.push(dom);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    const container = dom.window.document.querySelector('#root');
    if (!container) throw new Error('Missing test root');
    const root = createRoot(container);

    act(() =>
      root.render(<FusionMemberCards records={records as unknown as FusionMemberRecordView[]} />),
    );

    const articles = [...container.querySelectorAll('article')];
    const cards = articles.map((article) => article.parentElement!);
    expect(articles.map((article) => article.querySelector('h2')?.textContent)).toEqual([
      'zeta',
      'alpha',
      'empty',
      'failed',
      'omitted',
    ]);
    expect(
      articles.map((article) => article.querySelector('dt')?.nextElementSibling?.textContent),
    ).toEqual(['2', '1', '0', 'Not available', 'Not available']);
    expect(cards[0]?.textContent).toContain('src/other.ts:29');
    expect(cards[0]?.textContent).toContain(`${sharedFile}:12`);
    expect(cards[1]?.textContent).toContain(`${sharedFile}:12`);
    expect(cards[0]?.querySelectorAll('li')).toHaveLength(2);
    expect(cards[1]?.querySelectorAll('li')).toHaveLength(1);
    expect(cards[2]?.textContent).toContain('Completed successfully with zero findings.');
    expect(cards[3]?.textContent).toContain('Member work failed; no clean result is available.');
    expect(cards[4]?.textContent).toContain('No response received; result is unknown.');

    const changedMembership = splitFusionResults({
      members: ['alpha', 'new-owner'],
      headSha,
      results: [
        { agentId: 'new-owner', status: 'success' },
        { agentId: 'alpha', status: 'success' },
      ],
      findings: [{ owner: 'new-owner', finding: finding('f-new', 'new-owner', 'new.ts', 4) }],
    });
    act(() =>
      root.render(
        <FusionMemberCards records={changedMembership as unknown as FusionMemberRecordView[]} />,
      ),
    );

    const rerendered = [...container.querySelectorAll('article')];
    expect(rerendered.map((article) => article.querySelector('h2')?.textContent)).toEqual([
      'alpha',
      'new-owner',
    ]);
    expect(container.textContent).not.toContain('zeta');
    expect(container.textContent).not.toContain('failed');
    expect(container.textContent).toContain('new.ts:4');
    act(() => root.unmount());
  });

  it('rejects an inconsistent finding owner or reviewed head before rendering', () => {
    const valid = finding('f-valid', 'owner', 'src/file.ts', 8);
    const base = {
      members: ['owner', 'other'],
      headSha,
      results: [
        { agentId: 'owner', status: 'success' as const },
        { agentId: 'other', status: 'success' as const },
      ],
    };

    expect(() =>
      splitFusionResults({
        ...base,
        findings: [{ owner: 'other', finding: valid }],
      }),
    ).toThrow('Finding agent does not match owner');

    const wrongHead = FindingSchema.parse({ ...valid, headSha: 'b'.repeat(40) });
    expect(() =>
      splitFusionResults({
        ...base,
        findings: [{ owner: 'owner', finding: wrongHead }],
      }),
    ).toThrow('Finding head does not match');
  });
});
