import Link from 'next/link';
import { DraftHistory } from './draft-history';

export default async function PlanningPage({
  searchParams,
}: {
  searchParams: Promise<{
    session?: string | string[];
    version?: string | string[];
    requirement?: string | string[];
  }>;
}) {
  const { session, version, requirement } = await searchParams;
  return (
    <main className="shell">
      <h1>Planning session preview</h1>
      <p>Example data only. This preview does not connect to GitHub or represent your access.</p>
      {!Array.isArray(session) && (
        <p>
          <Link
            href={
              typeof session === 'string'
                ? `/dashboard-preview/interview?session=${encodeURIComponent(session)}`
                : '/dashboard-preview/interview'
            }
          >
            View interview preview
          </Link>
        </p>
      )}
      <DraftHistory sessionId={session} version={version} requirementKey={requirement} />
      <p>
        <Link href="/dashboard-preview">Return to dashboard preview</Link>
      </p>
    </main>
  );
}
