'use client';

import { useState } from 'react';
import type { Assessment } from './comparison';
import { renderComparisonMarkdown } from './markdown';

const FILENAME = 'assessment-comparison.md';

function hasAmbiguousFindingIdentities(assessments: readonly [Assessment, Assessment]): boolean {
  return assessments.some((assessment) => {
    const identities = new Set<string>();
    for (const finding of assessment.findings) {
      if (identities.has(finding.id)) return true;
      identities.add(finding.id);
    }
    return false;
  });
}

export function ComparisonExport({ assessments }: { assessments: [Assessment, Assessment] }) {
  const [error, setError] = useState<string | null>(null);
  const ambiguous = hasAmbiguousFindingIdentities(assessments);

  function download() {
    setError(null);
    let url: string | undefined;
    let anchor: HTMLAnchorElement | undefined;
    try {
      const blob = new Blob([renderComparisonMarkdown(assessments)], {
        type: 'text/markdown;charset=utf-8',
      });
      url = URL.createObjectURL(blob);
      anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = FILENAME;
      anchor.hidden = true;
      document.body.append(anchor);
      anchor.click();
    } catch {
      setError('The Markdown download could not be prepared. Please try again.');
    } finally {
      anchor?.remove();
      if (url) URL.revokeObjectURL(url);
    }
  }

  return (
    <section aria-label="Comparison export">
      <button type="button" onClick={download} disabled={ambiguous}>
        Download comparison as Markdown
      </button>
      {ambiguous && (
        <p role="status">Export unavailable: duplicate finding identities are ambiguous.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
