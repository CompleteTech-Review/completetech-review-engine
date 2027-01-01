import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ResultHistoryPreview,
  type ResultHistoryView,
} from '../app/dashboard-preview/review/result-history';

const result = (
  id: string,
  agentId: string,
  headSha: string,
  outcome: 'blocking' | 'non_blocking' | 'incomplete',
  stale: boolean,
) => ({ id, agentId, headSha, outcome, stale });

describe('result history preview', () => {
  it('shows a stale success beside incomplete current work and labels the provisional conclusion separately', () => {
    const data: ResultHistoryView = {
      status: 'available',
      conclusion: 'incomplete',
      history: [
        result(
          'long-id-security-1234567890',
          'security-reviewer',
          'old-head-1234567890',
          'non_blocking',
          true,
        ),
        result('current-quality', 'quality', 'current-head', 'incomplete', false),
      ],
    };
    const html = renderToStaticMarkup(<ResultHistoryPreview data={data} />);
    expect(html).toContain('Provisional conclusion: <strong>Incomplete</strong>');
    expect(html).toContain('security-reviewer');
    expect(html).toContain('old-head-1234567890');
    expect(html).toContain('Passing');
    expect(html).toContain('Stale');
    expect(html).toContain('Current');
    expect(html).toContain('aria-label="Earlier review results"');
    expect(html).toContain('<dt>Outcome</dt>');
  });

  it('keeps a stale blocker visible beside a clear current result without recomputing the conclusion', () => {
    const data: ResultHistoryView = {
      status: 'available',
      conclusion: 'non_blocking',
      history: [
        result('old-blocker', 'security', 'old-head', 'blocking', true),
        result('current-pass', 'quality', 'current-head', 'non_blocking', false),
      ],
    };
    const html = renderToStaticMarkup(<ResultHistoryPreview data={data} />);
    expect(html).toContain('Blocking');
    expect(html).toContain('Provisional conclusion: <strong>Passing</strong>');
    expect(html).toContain('Stale');
    expect(html).toContain('Current');
  });

  it('makes empty history explicit', () => {
    const html = renderToStaticMarkup(
      <ResultHistoryPreview
        data={{ status: 'available', history: [], conclusion: 'incomplete' }}
      />,
    );
    expect(html).toContain('No earlier results are available.');
  });

  it('explains unavailable history accessibly', () => {
    const html = renderToStaticMarkup(
      <ResultHistoryPreview data={{ status: 'unavailable', reason: 'partial_inventory' }} />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('History is incomplete because the inventory is partial.');
    expect(html).not.toContain('Provisional conclusion');
  });
});
