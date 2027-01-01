import { type EvidenceLevel, type Finding } from '@ctr/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  FindingDetailView,
  PREVIEW_CURRENT_HEAD_SHA,
  PREVIEW_REVIEWED_HEAD_SHA,
  previewFindingDetails,
  previewFindings,
  projectFindingDetail,
  type FindingDetailRecord,
} from '../app/dashboard-preview/finding/finding-detail';

const REVIEWED_SHA = PREVIEW_REVIEWED_HEAD_SHA;
const NEWER_SHA = PREVIEW_CURRENT_HEAD_SHA;

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'finding-1',
    fingerprint: 'fp-finding-1',
    agentId: 'access-first',
    title: 'Check boundary enforcement',
    body: 'Synthetic finding body for head-binding tests.',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.9,
    file: 'src/guard.ts',
    line: 17,
    status: 'open',
    headSha: REVIEWED_SHA,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<FindingDetailRecord> = {}): FindingDetailRecord {
  return {
    findingId: 'finding-1',
    headSha: REVIEWED_SHA,
    evidenceLevel: 'static_tool',
    reproducibility: 'Not reproduced (static tool output only)',
    assessments: ['Security reviewer: verify boundary.'],
    history: ['Recorded at reviewed head.'],
    toolOutput: 'static-check: line 17 <script>alert(1)</script>',
    patch: '- allow();\n+ check();',
    commentUrl: 'https://github.com/example/example/pull/1#discussion_r10',
    ...overrides,
  };
}

describe('finding evidence head binding', () => {
  it.each<{
    level: EvidenceLevel;
    expectedLabel: string;
    expectedReproduction: string;
  }>([
    {
      level: 'model_inferred',
      expectedLabel: 'Model inferred',
      expectedReproduction: 'Not reproduced (model inference only)',
    },
    {
      level: 'static_tool',
      expectedLabel: 'Static tool',
      expectedReproduction: 'Not reproduced (static tool output only)',
    },
    {
      level: 'test_reproduced',
      expectedLabel: 'Test reproduced',
      expectedReproduction: 'Reproduced by test',
    },
    {
      level: 'runtime_verified',
      expectedLabel: 'Runtime verified',
      expectedReproduction: 'Verified at runtime',
    },
  ])(
    'projects and renders evidence level $level and distinguishes reproduction',
    ({ level, expectedLabel, expectedReproduction }) => {
      const finding = makeFinding({ evidenceLevel: level });
      const detail = makeDetail({
        evidenceLevel: level,
        reproducibility: expectedReproduction,
      });

      const projection = projectFindingDetail({
        id: finding.id,
        currentHeadSha: NEWER_SHA,
        reviewedHeadSha: REVIEWED_SHA,
        findings: [finding],
        details: [detail],
      });

      expect(projection.status).toBe('ok');
      if (projection.status !== 'ok') return;

      expect(projection.evidenceLabel).toBe(expectedLabel);
      expect(projection.reproductionStatus).toBe(expectedReproduction);
      expect(projection.detail).toEqual(detail);
      expect(projection.detailUnavailableReason).toBeNull();

      const html = renderToStaticMarkup(<FindingDetailView projection={projection} />);
      expect(html).toContain(expectedLabel);
      expect(html).toContain(level);
      expect(html).toContain(expectedReproduction);
      if (level === 'static_tool' || level === 'model_inferred') {
        expect(html).toContain('Not reproduced');
      } else {
        expect(html).not.toContain('Not reproduced');
      }
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).not.toContain('<script>alert(1)</script>');
    },
  );

  it('renders an absent line without a trailing colon or undefined', () => {
    const finding = makeFinding({ line: undefined, file: 'src/naming.ts' });
    const detail = makeDetail({ findingId: finding.id });

    const projection = projectFindingDetail({
      id: finding.id,
      currentHeadSha: NEWER_SHA,
      reviewedHeadSha: REVIEWED_SHA,
      findings: [finding],
      details: [detail],
    });

    expect(projection.status).toBe('ok');
    const html = renderToStaticMarkup(<FindingDetailView projection={projection} />);
    expect(html).toContain('<code>src/naming.ts</code>');
    expect(html).not.toContain('src/naming.ts:');
    expect(html).not.toContain('undefined');
  });

  it('shows unavailable details when a detail record has the same ID at a newer head', () => {
    const finding = makeFinding({ headSha: REVIEWED_SHA });
    const newerHeadDetail = makeDetail({
      findingId: finding.id,
      headSha: NEWER_SHA,
      toolOutput: 'newer-head-output-must-not-appear',
    });

    const projection = projectFindingDetail({
      id: finding.id,
      currentHeadSha: NEWER_SHA,
      reviewedHeadSha: REVIEWED_SHA,
      findings: [finding],
      details: [newerHeadDetail],
    });

    expect(projection.status).toBe('ok');
    if (projection.status !== 'ok') return;

    expect(projection.detail).toBeNull();
    expect(projection.detailUnavailableReason).toBe('mismatched_head');

    const html = renderToStaticMarkup(<FindingDetailView projection={projection} />);
    expect(html).toContain('Evidence unavailable');
    expect(html).not.toContain('newer-head-output-must-not-appear');
  });

  it('shows unavailable details when a detail record has a mismatched evidence level', () => {
    const finding = makeFinding({ evidenceLevel: 'static_tool' });
    const mismatchedDetail = makeDetail({
      evidenceLevel: 'runtime_verified',
      toolOutput: 'mismatched-evidence-output',
    });

    const projection = projectFindingDetail({
      id: finding.id,
      currentHeadSha: NEWER_SHA,
      reviewedHeadSha: REVIEWED_SHA,
      findings: [finding],
      details: [mismatchedDetail],
    });

    expect(projection.status).toBe('ok');
    if (projection.status !== 'ok') return;

    expect(projection.detail).toBeNull();
    expect(projection.detailUnavailableReason).toBe('mismatched_evidence');

    const html = renderToStaticMarkup(<FindingDetailView projection={projection} />);
    expect(html).toContain('Evidence unavailable');
    expect(html).not.toContain('mismatched-evidence-output');
  });

  it('rejects duplicate finding IDs at the reviewed head', () => {
    const first = makeFinding({ title: 'First duplicate finding' });
    const second = makeFinding({ title: 'Second duplicate finding' });

    const projection = projectFindingDetail({
      id: first.id,
      currentHeadSha: NEWER_SHA,
      reviewedHeadSha: REVIEWED_SHA,
      findings: [first, second],
      details: [makeDetail()],
    });

    expect(projection).toEqual({ status: 'unavailable', reason: 'ambiguous_finding' });

    const html = renderToStaticMarkup(<FindingDetailView projection={projection} />);
    expect(html).toContain('Requested example finding is unavailable');
    expect(html).not.toContain('First duplicate finding');
    expect(html).not.toContain('Second duplicate finding');
  });

  it('shows unavailable details when duplicate detail records match the same finding and head', () => {
    const finding = makeFinding();
    const firstDetail = makeDetail({ toolOutput: 'first-duplicate-output' });
    const secondDetail = makeDetail({ toolOutput: 'second-duplicate-output' });

    const projection = projectFindingDetail({
      id: finding.id,
      currentHeadSha: NEWER_SHA,
      reviewedHeadSha: REVIEWED_SHA,
      findings: [finding],
      details: [firstDetail, secondDetail],
    });

    expect(projection.status).toBe('ok');
    if (projection.status !== 'ok') return;

    expect(projection.detail).toBeNull();
    expect(projection.detailUnavailableReason).toBe('ambiguous_detail');

    const html = renderToStaticMarkup(<FindingDetailView projection={projection} />);
    expect(html).toContain('Evidence unavailable');
    expect(html).not.toContain('first-duplicate-output');
    expect(html).not.toContain('second-duplicate-output');
  });

  it('returns unavailable when a finding exists only at a newer head', () => {
    const newerFinding = makeFinding({ headSha: NEWER_SHA, title: 'Newer head finding' });

    const projection = projectFindingDetail({
      id: newerFinding.id,
      currentHeadSha: NEWER_SHA,
      reviewedHeadSha: REVIEWED_SHA,
      findings: [newerFinding],
      details: [makeDetail({ headSha: NEWER_SHA })],
    });

    expect(projection).toEqual({ status: 'unavailable', reason: 'not_found' });
  });

  it('preserves a valid stale review for the default synthetic preview fixture', () => {
    const projection = projectFindingDetail({
      id: 'example-1',
      currentHeadSha: PREVIEW_CURRENT_HEAD_SHA,
      reviewedHeadSha: PREVIEW_REVIEWED_HEAD_SHA,
      findings: previewFindings,
      details: previewFindingDetails,
    });

    expect(projection.status).toBe('ok');
    if (projection.status !== 'ok') return;

    expect(projection.stale).toBe(true);
    expect(projection.finding.headSha).toBe(PREVIEW_REVIEWED_HEAD_SHA);
    expect(projection.detail?.headSha).toBe(PREVIEW_REVIEWED_HEAD_SHA);
    expect(projection.finding.evidenceLevel).toBe('static_tool');
    expect(projection.reproductionStatus).toContain('Not reproduced');

    const html = renderToStaticMarkup(<FindingDetailView projection={projection} />);
    expect(html).toContain(PREVIEW_REVIEWED_HEAD_SHA);
    expect(html).toContain('Not reproduced');
    expect(html).toContain('https://github.com/example/example/pull/1#discussion_r1');
  });

  it('ignores an extra detail record at a newer head when an exact reviewed-head record exists', () => {
    const finding = makeFinding({ headSha: REVIEWED_SHA });
    const reviewedDetail = makeDetail({
      headSha: REVIEWED_SHA,
      toolOutput: 'reviewed-head-output',
    });
    const newerDetail = makeDetail({
      headSha: NEWER_SHA,
      toolOutput: 'newer-head-output',
    });

    const projection = projectFindingDetail({
      id: finding.id,
      currentHeadSha: NEWER_SHA,
      reviewedHeadSha: REVIEWED_SHA,
      findings: [finding],
      details: [reviewedDetail, newerDetail],
    });

    expect(projection.status).toBe('ok');
    if (projection.status !== 'ok') return;

    expect(projection.detail).toEqual(reviewedDetail);
    const html = renderToStaticMarkup(<FindingDetailView projection={projection} />);
    expect(html).toContain('reviewed-head-output');
    expect(html).not.toContain('newer-head-output');
  });
});
