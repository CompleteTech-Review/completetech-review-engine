import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import QualityPage from '../app/dashboard-preview/quality/page';
import {
  SuiteResults,
  parseSuiteSummary,
  syntheticSuiteFixtures,
} from '../app/dashboard-preview/quality/suite-results';

const validBaseReport = {
  version: 1,
  runKind: 'nightly',
  runIdentity: 'a'.repeat(64),
  status: 'partial',
  expectedRuns: 2,
  completedRuns: 1,
  missing: [{ corpusDigest: 'b'.repeat(64), configurationDigest: 'c'.repeat(64) }],
  duplicate: [],
  unexpected: [],
  unfinished: [],
  groups: [
    {
      corpusDigest: 'b'.repeat(64),
      configurationDigests: ['c'.repeat(64)],
      completedRuns: 1,
      completedCases: 24,
      metrics: {
        precision: 0.92,
        recall: 0.85,
        blockingPrecision: null,
        falseBlockRate: 0,
        inlineCommentsPerPr: 0,
      },
      timeToFirstReviewStatus: 'not_measured',
      costPerPrStatus: 'not_measured',
    },
  ],
};

describe('quality suite results boundary validation', () => {
  it('accepts valid nightly and pre-release synthetic fixtures', () => {
    expect(syntheticSuiteFixtures.length).toBeGreaterThanOrEqual(2);
    const kinds = new Set<string>();
    for (const fixture of syntheticSuiteFixtures) {
      const parsed = parseSuiteSummary(fixture);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) kinds.add(parsed.value.runKind);
    }
    expect(kinds.has('nightly')).toBe(true);
    expect(kinds.has('pre-release')).toBe(true);
  });

  it('parses and renders the producer generated shared contract fixture', () => {
    const parsed = syntheticSuiteFixtures.map(parseSuiteSummary);
    expect(parsed.every((entry) => entry.ok)).toBe(true);
    const preRelease = parsed.find((entry) => entry.ok && entry.value.runKind === 'pre-release');
    const nightly = parsed.find((entry) => entry.ok && entry.value.runKind === 'nightly');
    expect(preRelease?.ok && preRelease.value).toMatchObject({
      status: 'complete',
      notification: 'not-needed',
      completedRuns: 2,
      groups: [
        {
          completedRuns: 1,
          corpusDigest: '603038965e372ce18160f20ea495b774b372a4f0c0f4e042ba7532ef1983c50e',
        },
        {
          completedRuns: 1,
          corpusDigest: '603038965e372ce18160f20ea495b774b372a4f0c0f4e042ba7532ef1983c50e',
        },
      ],
    });
    if (preRelease?.ok) {
      expect(preRelease.value.groups[0]?.configurationDigests).not.toEqual(
        preRelease.value.groups[1]?.configurationDigests,
      );
    }
    expect(nightly?.ok && nightly.value).toMatchObject({
      status: 'partial',
      notification: 'failed',
      duplicateCount: 1,
      failedRunCount: 1,
    });

    const html = renderToStaticMarkup(<SuiteResults />);
    const document = new JSDOM(html).window.document;
    const text = document.body.textContent ?? '';
    expect(text).toContain('Pre-release');
    expect(text).toContain('Outcome: Complete');
    expect(text).toContain('Duplicate slots: 1');
    expect(text).toContain('Notification: Failed (evaluation outcome unaffected)');
    expect(text).toContain('Blocking precision: Unavailable');
    expect(text).toContain('False-block rate: 0.0%');
    expect(text).toContain('Inline comments per PR: 0.0');
    expect(text).toContain('Configurations:');
  });

  it('rejects malformed envelopes and out-of-range fields without echoing raw input', () => {
    const secret = 'raw-secret-provider-output-do-not-leak';
    const invalidInputs: unknown[] = [
      null,
      undefined,
      'string-input',
      42,
      [],
      {},
      { notification: 'sent', report: { ...validBaseReport, version: 2, secret } },
      { notification: 'sent', report: { ...validBaseReport, runKind: 'weekly', secret } },
      { notification: 'sent', report: { ...validBaseReport, status: 'passed', secret } },
      { notification: 'queued', report: { ...validBaseReport, secret } },
      { notification: 'sent', report: { ...validBaseReport, expectedRuns: -1 } },
      { notification: 'sent', report: { ...validBaseReport, expectedRuns: 1.5 } },
      { notification: 'sent', report: { ...validBaseReport, expectedRuns: 1001 } },
      { notification: 'sent', report: { ...validBaseReport, completedRuns: 3 } },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          groups: [{ ...validBaseReport.groups[0]!, completedRuns: 2 }],
        },
      },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          groups: [{ ...validBaseReport.groups[0]!, completedRuns: 0 }],
        },
      },
      {
        notification: 'not-needed',
        report: { ...validBaseReport, status: 'partial' },
      },
      {
        notification: 'failed',
        report: {
          ...validBaseReport,
          status: 'complete',
          expectedRuns: 1,
          completedRuns: 1,
          missing: [],
        },
      },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          status: 'complete',
          expectedRuns: 2,
          completedRuns: 1,
        },
      },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          expectedRuns: 2,
          completedRuns: 2,
          missing: [],
        },
      },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          duplicate: [
            {
              corpusDigest: 'b'.repeat(64),
              configurationDigest: 'c'.repeat(64),
              runIds: Array.from({ length: 10001 }, (_, index) => `duplicate-${index}`),
            },
          ],
        },
      },
      { notification: 'sent', report: { ...validBaseReport, missing: 'not-an-array' } },
      { notification: 'sent', report: { ...validBaseReport, missing: [null] } },
      { notification: 'sent', report: { ...validBaseReport, runIdentity: '' } },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          unfinished: [{ runId: 'r-1', status: 'completed' }],
        },
      },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          unfinished: [{ runId: 'r-1', status: 'unknown_state' }],
        },
      },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          groups: [
            {
              corpusDigest: 'b'.repeat(64),
              completedRuns: 1,
              completedCases: 10,
              metrics: { precision: 1.2 },
            },
          ],
        },
      },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          groups: [
            {
              corpusDigest: 'b'.repeat(64),
              completedRuns: 1,
              completedCases: 10,
              metrics: { falseBlockRate: -0.1 },
            },
          ],
        },
      },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          groups: [
            {
              corpusDigest: 'b'.repeat(64),
              completedRuns: 1,
              completedCases: 10,
              metrics: { precision: Number.NaN },
            },
          ],
        },
      },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          groups: [
            {
              corpusDigest: 'b'.repeat(64),
              completedRuns: 1,
              completedCases: 10,
              metrics: { inlineCommentsPerPr: Number.POSITIVE_INFINITY },
            },
          ],
        },
      },
      {
        notification: 'sent',
        report: {
          ...validBaseReport,
          groups: [
            {
              corpusDigest: 'b'.repeat(64),
              completedRuns: 1,
              completedCases: 10,
              metrics: { precision: '92%' },
            },
          ],
        },
      },
    ];

    for (const bad of invalidInputs) {
      const parsed = parseSuiteSummary(bad);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.reason.length).toBeGreaterThan(0);
        expect(parsed.reason).not.toContain(secret);
      }
    }
  });

  it('accepts receipt-derived summary lists within the documented receipt bound', () => {
    const unfinished = Array.from({ length: 1001 }, (_, index) => ({
      runId: `run-${index}`,
      status: 'timed_out',
    }));
    const unexpected = Array.from({ length: 1001 }, (_, index) => ({
      runId: `unexpected-${index}`,
      corpusDigest: 'd'.repeat(64),
      configurationDigest: 'e'.repeat(64),
    }));

    const parsed = parseSuiteSummary({
      notification: 'sent',
      report: {
        ...validBaseReport,
        unfinished,
        unexpected,
      },
    });

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.otherUnfinishedStatuses).toHaveLength(1001);
      expect(parsed.value.unexpectedCount).toBe(1001);
    }
  });

  it('strips extra raw receipt and provider fields when validating', () => {
    const rawPayload = {
      notification: 'sent',
      rawReceipt: { body: 'SENSITIVE_RECEIPT_BODY' },
      providerOutput: 'SENSITIVE_PROVIDER_OUTPUT',
      report: {
        ...validBaseReport,
        receipts: [{ id: 'receipt-1', source: 'SENSITIVE_SOURCE' }],
        configuration: { prompt: 'SENSITIVE_PROMPT' },
        groups: [
          {
            ...validBaseReport.groups[0],
            configuration: { secret: 'SENSITIVE_CONFIG' },
            metrics: {
              ...validBaseReport.groups[0]!.metrics,
              providerTokens: 99999,
            },
          },
        ],
      },
    };

    const parsed = parseSuiteSummary(rawPayload);
    expect(parsed.ok).toBe(true);
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain('SENSITIVE_RECEIPT_BODY');
    expect(serialized).not.toContain('SENSITIVE_PROVIDER_OUTPUT');
    expect(serialized).not.toContain('SENSITIVE_SOURCE');
    expect(serialized).not.toContain('SENSITIVE_PROMPT');
    expect(serialized).not.toContain('SENSITIVE_CONFIG');
    expect(serialized).not.toContain('providerTokens');
  });
});

describe('quality suite results rendering', () => {
  it('renders both nightly and pre-release summaries visibly separate from sample agent series', () => {
    const html = renderToStaticMarkup(<QualityPage />);
    const document = new JSDOM(html).window.document;

    const suiteSection = document.querySelector('section[aria-labelledby="suite-results"]');
    const agentSection = document.querySelector('section[aria-labelledby="agent-series"]');
    const trendSection = document.querySelector('section[aria-labelledby="trends"]');

    expect(suiteSection).not.toBeNull();
    expect(agentSection).not.toBeNull();
    expect(trendSection).not.toBeNull();
    expect(suiteSection?.contains(agentSection)).toBe(false);
    expect(agentSection?.contains(suiteSection)).toBe(false);

    const text = suiteSection?.textContent ?? '';
    expect(text).toContain('Nightly and pre-release suite summaries');
    expect(text).toContain('Nightly');
    expect(text).toContain('Pre-release');
    expect(text).toContain('separate from the sample agent time series');
    expect(text).toContain('1 / 3 completed');
    expect(text).toContain('2 / 2 completed');
    expect(text).toContain('Outcome: Partial');
    expect(text).toContain('Outcome: Complete');
    expect(text).toContain('100.0%');
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('Infinity');
  });

  it('distinguishes a failed run from missing data and a failed notification without relying on color', () => {
    const html = renderToStaticMarkup(
      <SuiteResults
        entries={[
          {
            notification: 'failed',
            report: {
              version: 1,
              runKind: 'nightly',
              runIdentity: '1'.repeat(64),
              status: 'partial',
              expectedRuns: 3,
              completedRuns: 0,
              missing: [{ corpusDigest: '2'.repeat(64), configurationDigest: '3'.repeat(64) }],
              duplicate: [],
              unexpected: [],
              unfinished: [{ runId: 'run-failed-1', status: 'failed' }],
              groups: [],
            },
          },
          {
            notification: 'sent',
            report: {
              version: 1,
              runKind: 'pre-release',
              runIdentity: '4'.repeat(64),
              status: 'partial',
              expectedRuns: 2,
              completedRuns: 0,
              missing: [{ corpusDigest: '5'.repeat(64), configurationDigest: '6'.repeat(64) }],
              duplicate: [],
              unexpected: [],
              unfinished: [],
              groups: [],
            },
          },
          {
            notification: 'failed',
            report: {
              version: 1,
              runKind: 'pre-release',
              runIdentity: '7'.repeat(64),
              status: 'partial',
              expectedRuns: 2,
              completedRuns: 0,
              missing: [{ corpusDigest: '8'.repeat(64), configurationDigest: '9'.repeat(64) }],
              duplicate: [],
              unexpected: [],
              unfinished: [],
              groups: [],
            },
          },
        ]}
      />,
    );
    const document = new JSDOM(html).window.document;
    const articles = [...document.querySelectorAll('article')];
    expect(articles).toHaveLength(3);

    const failedRunAndNotification = articles[0]!.textContent ?? '';
    expect(failedRunAndNotification).toContain('Outcome: Partial');
    expect(failedRunAndNotification).toContain('Failed runs: 1');
    expect(failedRunAndNotification).toContain('Missing data: 1');
    expect(failedRunAndNotification).toContain(
      'Notification: Failed (evaluation outcome unaffected)',
    );

    const missingOnly = articles[1]!.textContent ?? '';
    expect(missingOnly).toContain('Outcome: Partial');
    expect(missingOnly).toContain('Failed runs: 0');
    expect(missingOnly).toContain('Missing data: 1');
    expect(missingOnly).toContain('Notification: Sent');

    const partialButNotificationFailed = articles[2]!.textContent ?? '';
    expect(partialButNotificationFailed).toContain('Outcome: Partial');
    expect(partialButNotificationFailed).toContain('Failed runs: 0');
    expect(partialButNotificationFailed).toContain('Missing data: 1');
    expect(partialButNotificationFailed).toContain(
      'Notification: Failed (evaluation outcome unaffected)',
    );
  });

  it('renders unavailable rates as unavailable even when adjacent values are zero', () => {
    const html = renderToStaticMarkup(
      <SuiteResults
        entries={[
          {
            notification: 'sent',
            report: validBaseReport,
          },
        ]}
      />,
    );
    const document = new JSDOM(html).window.document;
    const text = document.body.textContent ?? '';

    expect(text).toContain('Precision: 92.0%');
    expect(text).toContain('Recall: 85.0%');
    expect(text).toContain('Blocking precision: Unavailable');
    expect(text).toContain('False-block rate: 0.0%');
    expect(text).toContain('Inline comments per PR: 0.0');
    expect(text).toContain('Time to first review: Not measured');
    expect(text).toContain('Cost per PR: Not measured');
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('Infinity');
  });

  it('handles incomplete inputs including empty matrix, null metrics, duplicates, unexpected runs, and other unfinished statuses', () => {
    const html = renderToStaticMarkup(
      <SuiteResults
        entries={[
          {
            notification: 'sent',
            report: {
              version: 1,
              runKind: 'nightly',
              runIdentity: '8'.repeat(64),
              status: 'partial',
              expectedRuns: 0,
              completedRuns: 0,
              missing: [],
              duplicate: [
                {
                  corpusDigest: 'a'.repeat(64),
                  configurationDigest: 'b'.repeat(64),
                  runIds: ['dup-1', 'dup-2'],
                },
              ],
              unexpected: [
                {
                  runId: 'unexp-1',
                  corpusDigest: 'c'.repeat(64),
                  configurationDigest: 'd'.repeat(64),
                },
              ],
              unfinished: [
                { runId: 'run-to', status: 'timed_out' },
                { runId: 'run-can', status: 'cancelled' },
                { runId: 'run-inc', status: 'incomplete' },
              ],
              groups: [
                {
                  corpusDigest: 'e'.repeat(64),
                  configurationDigests: ['f'.repeat(64)],
                  completedRuns: 0,
                  completedCases: 0,
                  metrics: null,
                },
              ],
            },
          },
        ]}
      />,
    );
    const text = new JSDOM(html).window.document.body.textContent ?? '';
    expect(text).toContain('0 / 0 completed');
    expect(text).toContain('Empty expected matrix');
    expect(text).toContain('Failed runs: 0');
    expect(text).toContain('Other unfinished runs: 3');
    expect(text).toContain('timed_out');
    expect(text).toContain('cancelled');
    expect(text).toContain('incomplete');
    expect(text).toContain('Duplicate slots: 1');
    expect(text).toContain('Unexpected runs: 1');
    expect(text).toContain('No metrics available');
  });

  it('renders readable validation error for malformed inputs and hides raw receipt contents', () => {
    const secretMarker = 'LEAK_CHECK_RAW_RECEIPT_98765';
    const html = renderToStaticMarkup(
      <SuiteResults
        entries={[
          {
            notification: 'sent',
            rawReceipt: secretMarker,
            report: {
              ...validBaseReport,
              providerOutput: secretMarker,
              receipts: [{ diff: secretMarker }],
            },
          },
          {
            notification: 'sent',
            rawReceipt: secretMarker,
            report: {
              version: 99,
              runKind: 'invalid',
              payload: secretMarker,
            },
          },
        ]}
      />,
    );
    expect(html).not.toContain(secretMarker);
    expect(html).not.toContain('rawReceipt');
    expect(html).not.toContain('providerOutput');
    expect(html).toContain('Outcome: Invalid summary input');
  });

  it('renders the safe error view for contradictory group counts and notification states', () => {
    const html = renderToStaticMarkup(
      <SuiteResults
        entries={[
          {
            notification: 'sent',
            report: {
              ...validBaseReport,
              groups: [{ ...validBaseReport.groups[0]!, completedRuns: 0 }],
            },
          },
          {
            notification: 'failed',
            report: {
              ...validBaseReport,
              status: 'complete',
              expectedRuns: 1,
              completedRuns: 1,
              missing: [],
            },
          },
        ]}
      />,
    );
    expect(html.match(/Outcome: Invalid summary input/g)).toHaveLength(2);
    expect(html).toContain('Metric group counts do not match completed runs.');
    expect(html).toContain('Notification status does not match the suite outcome.');
  });
});
