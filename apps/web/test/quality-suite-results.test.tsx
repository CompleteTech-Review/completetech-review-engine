import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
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
    expect(text).toContain('1 / 2 completed');
    expect(text).toContain('2 / 2 completed');
    expect(text).toContain('Outcome: Partial');
    expect(text).toContain('Outcome: Complete');
    expect(text).toContain('92.0%');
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
              completedRuns: 1,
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
              completedRuns: 1,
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
              status: 'complete',
              expectedRuns: 2,
              completedRuns: 2,
              missing: [],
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

    const completeButNotificationFailed = articles[2]!.textContent ?? '';
    expect(completeButNotificationFailed).toContain('Outcome: Complete');
    expect(completeButNotificationFailed).toContain('Failed runs: 0');
    expect(completeButNotificationFailed).toContain('Missing data: 0');
    expect(completeButNotificationFailed).toContain(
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

  it('keeps distinct configurations sharing a corpus separate with colliding short prefixes', () => {
    const sharedCorpus = 'a'.repeat(64);
    const configPrefix = 'bbbbbbbbbbbb';
    const configOne = `${configPrefix}${'1'.repeat(52)}`;
    const configTwo = `${configPrefix}${'2'.repeat(52)}`;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const report = {
        version: 1,
        runKind: 'nightly' as const,
        runIdentity: '9'.repeat(64),
        status: 'partial' as const,
        expectedRuns: 3,
        completedRuns: 2,
        missing: [{ corpusDigest: sharedCorpus, configurationDigest: 'd'.repeat(64) }],
        duplicate: [],
        unexpected: [],
        unfinished: [],
        groups: [
          {
            corpusDigest: sharedCorpus,
            configurationDigests: [configOne],
            completedRuns: 1,
            completedCases: 12,
            metrics: {
              precision: 0.9,
              recall: null,
              blockingPrecision: 1,
              falseBlockRate: 0,
              inlineCommentsPerPr: 0.5,
            },
            timeToFirstReviewStatus: 'not_measured' as const,
            costPerPrStatus: 'not_measured' as const,
          },
          {
            corpusDigest: sharedCorpus,
            configurationDigests: [configTwo],
            completedRuns: 1,
            completedCases: 28,
            metrics: {
              precision: 0.5,
              recall: 0.75,
              blockingPrecision: null,
              falseBlockRate: 0.25,
              inlineCommentsPerPr: 2.0,
            },
            timeToFirstReviewStatus: 'not_measured' as const,
            costPerPrStatus: 'not_measured' as const,
          },
        ],
      };

      const parsed = parseSuiteSummary({ notification: 'failed', report });
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value.groups[0]?.configurationDigests).toEqual([configOne]);
        expect(parsed.value.groups[1]?.configurationDigests).toEqual([configTwo]);
      }

      const html = renderToStaticMarkup(
        <SuiteResults entries={[{ notification: 'failed', report }]} />,
      );
      expect(errorSpy).not.toHaveBeenCalled();

      const document = new JSDOM(html).window.document;
      const groups = [...document.querySelectorAll('[role="group"]')];
      expect(groups).toHaveLength(2);

      const labelOne = groups[0]!.getAttribute('aria-label') ?? '';
      const labelTwo = groups[1]!.getAttribute('aria-label') ?? '';
      expect(labelOne).not.toBe(labelTwo);
      expect(labelOne).toContain(configOne);
      expect(labelTwo).toContain(configTwo);

      const textOne = groups[0]!.textContent ?? '';
      const textTwo = groups[1]!.textContent ?? '';
      expect(textOne).toContain(configOne);
      expect(textOne).toContain('12 completed cases');
      expect(textOne).toContain('Precision: 90.0%');
      expect(textOne).toContain('Recall: Unavailable');
      expect(textOne).toContain('Blocking precision: 100.0%');
      expect(textOne).not.toContain(configTwo);

      expect(textTwo).toContain(configTwo);
      expect(textTwo).toContain('28 completed cases');
      expect(textTwo).toContain('Precision: 50.0%');
      expect(textTwo).toContain('Recall: 75.0%');
      expect(textTwo).toContain('Blocking precision: Unavailable');
      expect(textTwo).not.toContain(configOne);

      const articleText = document.querySelector('article')?.textContent ?? '';
      expect(articleText).toContain('Outcome: Partial');
      expect(articleText).toContain('Notification: Failed (evaluation outcome unaffected)');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('keeps multiple timeout variants canonical across digest and group reordering', () => {
    const sharedCorpus = 'e'.repeat(64);
    const variantFast = '1'.repeat(64);
    const variantSlow = '2'.repeat(64);
    const otherConfig = '3'.repeat(64);

    const groupWithVariants = {
      corpusDigest: sharedCorpus,
      configurationDigests: [variantSlow, variantFast],
      completedRuns: 2,
      completedCases: 40,
      metrics: {
        precision: 0.8,
        recall: 0.7,
        blockingPrecision: 0.9,
        falseBlockRate: 0.1,
        inlineCommentsPerPr: 1.5,
      },
    };
    const otherGroup = {
      corpusDigest: sharedCorpus,
      configurationDigests: [otherConfig],
      completedRuns: 1,
      completedCases: 10,
      metrics: null,
    };

    const first = parseSuiteSummary({
      notification: 'sent',
      report: {
        ...validBaseReport,
        expectedRuns: 4,
        completedRuns: 3,
        groups: [groupWithVariants, otherGroup],
      },
    });
    const reordered = parseSuiteSummary({
      notification: 'sent',
      report: {
        ...validBaseReport,
        expectedRuns: 4,
        completedRuns: 3,
        groups: [
          otherGroup,
          { ...groupWithVariants, configurationDigests: [variantFast, variantSlow] },
        ],
      },
    });

    expect(first.ok).toBe(true);
    expect(reordered.ok).toBe(true);
    if (first.ok && reordered.ok) {
      expect(first.value.groups[0]?.configurationDigests).toEqual([variantFast, variantSlow]);
      expect(reordered.value.groups[1]?.configurationDigests).toEqual([variantFast, variantSlow]);
    }

    const html = renderToStaticMarkup(
      <SuiteResults
        entries={[
          {
            notification: 'sent',
            report: {
              ...validBaseReport,
              expectedRuns: 4,
              completedRuns: 3,
              groups: [otherGroup, groupWithVariants],
            },
          },
        ]}
      />,
    );
    const groups = [...new JSDOM(html).window.document.querySelectorAll('[role="group"]')];
    expect(groups).toHaveLength(2);
    expect(groups[0]!.textContent).toContain(otherConfig);
    expect(groups[0]!.textContent).toContain('10 completed cases');
    expect(groups[0]!.textContent).toContain('No metrics available for this corpus group.');
    expect(groups[1]!.textContent).toContain(
      `Configuration digests (2): ${variantFast}, ${variantSlow}`,
    );
    expect(groups[1]!.textContent).toContain('40 completed cases');
    expect(groups[1]!.textContent).toContain('Precision: 80.0%');
  });

  it('rejects malformed configurationDigests lists and duplicate group identities without leaking input', () => {
    const secret = 'CONFIG_SECRET_DO_NOT_ECHO';
    const corpus = 'f'.repeat(64);
    const cfg = 'a'.repeat(64);
    const invalidGroups: unknown[] = [
      [{ ...validBaseReport.groups[0], configurationDigests: null }],
      [{ ...validBaseReport.groups[0], configurationDigests: 'not-an-array' }],
      [{ ...validBaseReport.groups[0], configurationDigests: {} }],
      [{ ...validBaseReport.groups[0], configurationDigests: [] }],
      [{ ...validBaseReport.groups[0], configurationDigests: [123] }],
      [{ ...validBaseReport.groups[0], configurationDigests: [''] }],
      [{ ...validBaseReport.groups[0], configurationDigests: [`bad token ${secret}`] }],
      [{ ...validBaseReport.groups[0], configurationDigests: [cfg, cfg] }],
      [
        {
          ...validBaseReport.groups[0],
          configurationDigests: Array.from({ length: 1001 }, (_, i) => `cfg-${i}`),
        },
      ],
      [
        { ...validBaseReport.groups[0], corpusDigest: corpus, configurationDigests: [cfg] },
        { ...validBaseReport.groups[0], corpusDigest: corpus, configurationDigests: [cfg] },
      ],
      [
        { ...validBaseReport.groups[0], corpusDigest: corpus },
        { ...validBaseReport.groups[0], corpusDigest: corpus },
      ],
    ];

    for (const groups of invalidGroups) {
      const parsed = parseSuiteSummary({
        notification: 'sent',
        report: { ...validBaseReport, groups },
      });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.reason).not.toContain(secret);
      }
    }
  });

  it('keeps legacy synthetic single-group summaries readable when configurationDigests is absent', () => {
    const parsed = parseSuiteSummary({
      notification: 'sent',
      report: {
        ...validBaseReport,
        groups: [
          {
            ...validBaseReport.groups[0],
            configuration: { preset: 'should-not-leak', model: 'secret-model' },
          },
        ],
      },
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.groups[0]?.configurationDigests).toEqual([]);
    }

    const html = renderToStaticMarkup(
      <SuiteResults
        entries={[
          {
            notification: 'sent',
            report: {
              ...validBaseReport,
              groups: [
                {
                  ...validBaseReport.groups[0],
                  configuration: { preset: 'should-not-leak', model: 'secret-model' },
                },
              ],
            },
          },
        ]}
      />,
    );
    expect(html).toContain('Configuration digests: Not provided');
    expect(html).not.toContain('should-not-leak');
    expect(html).not.toContain('secret-model');
  });
});
