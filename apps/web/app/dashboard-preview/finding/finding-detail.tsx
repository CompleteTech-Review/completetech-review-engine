import {
  FindingSchema,
  evidenceLevelMayBlockByDefault,
  type EvidenceLevel,
  type Finding,
} from '@ctr/core';

/** Synthetic full 40-char lowercase hex commit SHAs matching the review preview short heads. */
export const PREVIEW_CURRENT_HEAD_SHA = 'abc1234000000000000000000000000000000000';
export const PREVIEW_REVIEWED_HEAD_SHA = 'def5678000000000000000000000000000000000';

export type FindingDetailRecord = {
  readonly findingId: string;
  readonly headSha: string;
  readonly evidenceLevel: EvidenceLevel;
  readonly reproducibility: string;
  readonly assessments: readonly string[];
  readonly history: readonly string[];
  readonly toolOutput: string;
  readonly patch: string;
  readonly commentUrl: string;
};

export const EVIDENCE_LEVEL_PRESENTATION: Readonly<
  Record<EvidenceLevel, { readonly label: string; readonly reproductionStatus: string }>
> = Object.freeze({
  model_inferred: {
    label: 'Model inferred',
    reproductionStatus: 'Not reproduced (model inference only)',
  },
  static_tool: {
    label: 'Static tool',
    reproductionStatus: 'Not reproduced (static tool output only)',
  },
  test_reproduced: {
    label: 'Test reproduced',
    reproductionStatus: 'Reproduced by test',
  },
  runtime_verified: {
    label: 'Runtime verified',
    reproductionStatus: 'Verified at runtime',
  },
});

/** Synthetic findings tied to the reviewed commit SHA using the core Finding contract. */
export const previewFindings: readonly Finding[] = Object.freeze([
  FindingSchema.parse({
    id: 'example-1',
    fingerprint: 'preview-fp-example-1',
    agentId: 'access-first',
    title: 'Check an authorization boundary',
    body: 'Example finding illustrating an authorization boundary check at the reviewed head.',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.9,
    file: 'src/access.ts',
    line: 42,
    status: 'open',
    headSha: PREVIEW_REVIEWED_HEAD_SHA,
  }),
  FindingSchema.parse({
    id: 'example-2',
    fingerprint: 'preview-fp-example-2',
    agentId: 'clean-code',
    title: 'Consider clearer naming',
    body: 'Example advisory finding illustrating missing evidence details.',
    severity: 'low',
    evidenceLevel: 'model_inferred',
    confidence: 0.6,
    file: 'src/naming.ts',
    status: 'open',
    headSha: PREVIEW_REVIEWED_HEAD_SHA,
  }),
]);

/** Illustrative evidence records bound to both finding ID and reviewed commit SHA. */
export const previewFindingDetails: readonly FindingDetailRecord[] = Object.freeze([
  {
    findingId: 'example-1',
    headSha: PREVIEW_REVIEWED_HEAD_SHA,
    evidenceLevel: 'static_tool',
    reproducibility: 'Not reproduced in the fictional example (static tool output only)',
    assessments: [
      'Security reviewer: investigate the boundary.',
      'Quality reviewer: add a regression test.',
    ],
    history: ['Detected in the example review.', 'Reviewed by the example reviewers.'],
    toolOutput: 'Example output: rejected <script>example</script>',
    patch: '- return allow(request);\n+ return checkAccess(request);',
    commentUrl: 'https://github.com/example/example/pull/1#discussion_r1',
  },
]);

export type FindingDetailProjectionInput = {
  readonly id: string | string[] | undefined;
  readonly currentHeadSha: string;
  readonly reviewedHeadSha: string;
  readonly findings: readonly Finding[];
  readonly details: readonly FindingDetailRecord[];
};

export type DetailUnavailableReason =
  'missing_detail' | 'ambiguous_detail' | 'mismatched_head' | 'mismatched_evidence';

export type FindingDetailProjection =
  | {
      readonly status: 'unavailable';
      readonly reason: 'invalid_id' | 'not_found' | 'ambiguous_finding';
    }
  | {
      readonly status: 'ok';
      readonly finding: Finding;
      readonly blocking: boolean;
      readonly currentHeadSha: string;
      readonly reviewedHeadSha: string;
      readonly stale: boolean;
      readonly evidenceLabel: string;
      readonly reproductionStatus: string;
      readonly detail: FindingDetailRecord | null;
      readonly detailUnavailableReason: DetailUnavailableReason | null;
    };

/**
 * Projects a single finding and its evidence detail for the exact finding ID and reviewed SHA.
 * Returns unavailable states for missing, invalid, ambiguous or mismatched records.
 */
export function projectFindingDetail(input: FindingDetailProjectionInput): FindingDetailProjection {
  const { id, currentHeadSha, reviewedHeadSha, findings, details } = input;
  if (typeof id !== 'string' || id.length === 0) {
    return { status: 'unavailable', reason: 'invalid_id' };
  }

  const matchingAtReviewedHead = findings.filter(
    (item) => item.id === id && item.headSha === reviewedHeadSha,
  );
  if (matchingAtReviewedHead.length === 0) {
    return { status: 'unavailable', reason: 'not_found' };
  }
  if (matchingAtReviewedHead.length > 1) {
    return { status: 'unavailable', reason: 'ambiguous_finding' };
  }

  const parsed = FindingSchema.safeParse(matchingAtReviewedHead[0]);
  if (!parsed.success) {
    return { status: 'unavailable', reason: 'not_found' };
  }
  const finding = parsed.data;
  const presentation = EVIDENCE_LEVEL_PRESENTATION[finding.evidenceLevel];

  const detailsForId = details.filter((item) => item.findingId === finding.id);
  const detailsAtHead = detailsForId.filter((item) => item.headSha === finding.headSha);

  let detail: FindingDetailRecord | null = null;
  let detailUnavailableReason: DetailUnavailableReason | null = null;

  if (detailsAtHead.length === 0) {
    detailUnavailableReason = detailsForId.length > 0 ? 'mismatched_head' : 'missing_detail';
  } else if (detailsAtHead.length > 1) {
    detailUnavailableReason = 'ambiguous_detail';
  } else {
    const [candidate] = detailsAtHead;
    if (candidate === undefined) {
      detailUnavailableReason = 'missing_detail';
    } else if (candidate.evidenceLevel !== finding.evidenceLevel) {
      detailUnavailableReason = 'mismatched_evidence';
    } else {
      detail = candidate;
    }
  }

  return {
    status: 'ok',
    finding,
    blocking: evidenceLevelMayBlockByDefault(finding.evidenceLevel),
    currentHeadSha,
    reviewedHeadSha,
    stale: currentHeadSha !== reviewedHeadSha,
    evidenceLabel: presentation.label,
    reproductionStatus: presentation.reproductionStatus,
    detail,
    detailUnavailableReason,
  };
}

export function FindingDetailView({ projection }: { projection: FindingDetailProjection }) {
  if (projection.status === 'unavailable') {
    return <p>Requested example finding is unavailable.</p>;
  }

  const { finding, blocking, evidenceLabel, reproductionStatus, detail } = projection;
  const location = finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;

  return (
    <article>
      <h2>{finding.title}</h2>
      <p>
        {finding.severity} · {blocking ? 'Blocking' : 'Nonblocking'}
      </p>
      {!detail ? (
        <p>Evidence unavailable for this example finding.</p>
      ) : (
        <>
          <h3>File and line</h3>
          <p>
            <code>{location}</code>
          </p>
          <h3>Reviewed commit</h3>
          <p>
            <code>{finding.headSha}</code>
          </p>
          <h3>Evidence level</h3>
          <p>
            {evidenceLabel} ({finding.evidenceLevel})
          </p>
          <h3>Reproducibility</h3>
          <p>{reproductionStatus}</p>
          <p>{detail.reproducibility}</p>
          <h3>Reviewer assessments</h3>
          <ul>
            {detail.assessments.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <h3>History</h3>
          <ul>
            {detail.history.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <h3>Tool output</h3>
          <pre>{detail.toolOutput}</pre>
          <h3>Patch</h3>
          <pre>{detail.patch}</pre>
          <h3>GitHub comment</h3>
          <p>
            <a href={detail.commentUrl}>View example GitHub comment</a>
          </p>
        </>
      )}
    </article>
  );
}
