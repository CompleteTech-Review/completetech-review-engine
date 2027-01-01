import Link from 'next/link';
import { ReviewSummary } from '../review/review-summary';
import {
  FindingDetailView,
  PREVIEW_CURRENT_HEAD_SHA,
  PREVIEW_REVIEWED_HEAD_SHA,
  previewFindingDetails,
  previewFindings,
  projectFindingDetail,
} from './finding-detail';
import styles from './preview-finding.module.css';

export default async function FindingPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string | string[] }>;
}) {
  const { id } = await searchParams;
  const projection = projectFindingDetail({
    id,
    currentHeadSha: PREVIEW_CURRENT_HEAD_SHA,
    reviewedHeadSha: PREVIEW_REVIEWED_HEAD_SHA,
    findings: previewFindings,
    details: previewFindingDetails,
  });

  return (
    <main className={`shell ${styles.finding}`}>
      <h1>Finding preview</h1>
      <p>Example data only. This preview does not connect to GitHub or represent your access.</p>
      {projection.status === 'ok' && <ReviewSummary />}
      <FindingDetailView projection={projection} />
      <p>
        <Link href="/dashboard-preview/review">Return to review preview</Link>
      </p>
    </main>
  );
}
