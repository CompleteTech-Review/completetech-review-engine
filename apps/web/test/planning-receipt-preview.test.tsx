import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DraftHistory } from '../app/dashboard-preview/planning/draft-history';

function render(sessionId: string, version?: string | string[]) {
  return renderToStaticMarkup(<DraftHistory sessionId={sessionId} version={version} />);
}

describe('fictional planning receipt preview', () => {
  it('shows counts and a named local view link only for an exact approved binding', () => {
    const html = render('history', '1');
    expect(html).toContain('Recorded receipt: complete');
    expect(html).toContain('3 recorded objects · 2 ready');
    expect(html).toContain(
      'aria-label="Open example project for version 1" href="/dashboard-preview/planning?session=history&amp;version=1#requirements"',
    );
  });

  it('shows explicit unavailable evidence when no receipt was recorded', () => {
    const html = render('missing-verifier');
    expect(html).toContain('Receipt evidence unavailable for this draft.');
    expect(html).not.toContain('recorded objects');
    expect(html).not.toContain(' ready');
    expect(html).not.toContain('Open example project');
  });

  it('rejects a receipt bound to a different session', () => {
    const html = render('conflicting');
    expect(html).toContain('Receipt evidence conflicts with the selected session or version.');
    expect(html).not.toContain('recorded objects');
    expect(html).not.toContain('Open example project');
  });

  it('rejects an older content binding even when session and version match', () => {
    const html = render('stale');
    expect(html).toContain('Receipt evidence is stale for this content binding.');
    expect(html).not.toContain('7 recorded objects');
    expect(html).not.toContain('5 ready');
    expect(html).not.toContain('Open example project');
  });

  it('keeps partial progress distinct from a successful receipt', () => {
    const html = render('partial');
    expect(html).toContain('Partial progress recorded; no successful receipt is available.');
    expect(html).not.toContain('Recorded receipt: complete');
    expect(html).not.toContain('recorded objects');
    expect(html).not.toContain(' ready');
    expect(html).not.toContain('Open example project');
  });

  it('rejects repeated version parameters instead of selecting the first one', () => {
    const html = render('history', ['1', '1']);
    expect(html).toContain('Requested draft version is unavailable.');
    expect(html).not.toContain('Recorded receipt: complete');
    expect(html).not.toContain('3 recorded objects');
    expect(html).not.toContain('Open example project');
  });
});
