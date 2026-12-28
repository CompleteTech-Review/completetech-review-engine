import Link from 'next/link';
import { reviewOutcomesFixture } from '../review/review-outcomes';
import { ReviewSummary } from '../review/review-summary';
import styles from './preview-finding.module.css';

type Detail = {
  id: string;
  file: string;
  line: number;
  evidenceLevel: string;
  reproducibility: string;
  assessments: readonly string[];
  history: readonly string[];
  toolOutput: string;
  patch: string;
  commentUrl: string;
};

// These records are illustrative and are joined only to the matching review fixture ID.
const details: readonly Detail[] = [
  {
    id: 'example-1',
    file: 'src/access.ts',
    line: 42,
    evidenceLevel: 'Tool observed',
    reproducibility: 'Reproduced in the fictional example',
    assessments: [
      'Security reviewer: investigate the boundary.',
      'Quality reviewer: add a regression test.',
    ],
    history: ['Detected in the example review.', 'Reviewed by the example reviewers.'],
    toolOutput: 'Example output: rejected <script>example</script>',
    patch: '- return allow(request);\n+ return checkAccess(request);',
    commentUrl: 'https://github.com/example/example/pull/1#discussion_r1',
  },
];

export default async function FindingPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string | string[] }>;
}) {
  const { id } = await searchParams;
  const finding =
    typeof id === 'string'
      ? reviewOutcomesFixture.findings.find((item) => item.id === id)
      : undefined;
  const detail = finding ? details.find((item) => item.id === finding.id) : undefined;

  return (
    <main className={`shell ${styles.finding}`}>
      <h1>Finding preview</h1>
      <p>Example data only. This preview does not connect to GitHub or represent your access.</p>
      {finding && <ReviewSummary />}
      {!finding ? (
        <p>Requested example finding is unavailable.</p>
      ) : (
        <article>
          <h2>{finding.title}</h2>
          <p>
            {finding.severity} · {finding.blocking ? 'Blocking' : 'Nonblocking'}
          </p>
          {!detail ? (
            <p>Evidence unavailable for this example finding.</p>
          ) : (
            <>
              <h3>File and line</h3>
              <p>
                <code>
                  {detail.file}:{detail.line}
                </code>
              </p>
              <h3>Evidence level</h3>
              <p>{detail.evidenceLevel}</p>
              <h3>Reproducibility</h3>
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
      )}
      <p>
        <Link href="/dashboard-preview/review">Return to review preview</Link>
      </p>
    </main>
  );
}
