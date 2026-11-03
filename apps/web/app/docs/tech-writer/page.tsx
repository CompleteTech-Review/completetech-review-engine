import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Tech Writer guide — CompleteTech Review',
  description: 'Scope a project, approve a draft and verify the Tech Writer write-back.',
};

export default function TechWriterPage() {
  return (
    <article className="docs-article">
      <p className="eyebrow">Tech Writer guide</p>
      <h1>From an idea to an approved plan.</h1>
      <p className="docs-lead">
        The Tech Writer is an optional, separate planner app. It interviews a customer, drafts an
        approved scope and writes issues, milestones and Project items only after a write-access
        approval.
      </p>
      <p>
        <span className="badge">Optional planner · planned M4</span>
      </p>

      <section>
        <h2>Session flow</h2>
        <ol className="docs-steps">
          <li>
            <strong>Start from the issue form.</strong> A customer opens the “Scope a project” form
            and states what to build, who will use it and what is already decided.
          </li>
          <li>
            <strong>Interview in small rounds.</strong> Each round asks at most three questions.
            Every option carries Recommended, Standard practice or Caution guidance, plus Not sure
            and Why it matters; answers record how the engaged specialists change.
          </li>
          <li>
            <strong>Draft the scope.</strong> The draft contains requirements, milestones,
            specialist engagement and the delivery plan, versioned as a specific draft.
          </li>
          <li>
            <strong>Verify independently.</strong> A verifier-tier model from a different vendor
            checks the draft; contradictions are fixed and unsupported statements are marked
            proposed.
          </li>
          <li>
            <strong>Approve the exact version.</strong> A user with write access approves one draft
            version. Other approvals are rejected, and the approval is audited.
          </li>
          <li>
            <strong>Write and read back.</strong> The planner creates the approved issues,
            milestones and Project items, reads every object back and posts a receipt whose counts
            match the approved draft. A retry converges instead of duplicating.
          </li>
        </ol>
      </section>

      <section className="docs-callout">
        <h2>Comments-only mode</h2>
        <p>
          The planner writes nothing when <code>PLANNER_WRITES=false</code>, which is the default.
          It can still post comments and a draft for review; write-back requires the explicit
          configuration and the approval gate.
        </p>
      </section>

      <section>
        <h2>Boundaries</h2>
        <ul className="docs-list">
          <li>The review app and planner app are separate GitHub Apps.</li>
          <li>The review app holds no issue, milestone or Project write permission.</li>
          <li>The planner can only write the objects in the approved, read-back draft.</li>
          <li>Every write and approval is auditable.</li>
        </ul>
      </section>

      <p>
        The planner is not part of the current hosted install. See the{' '}
        <Link href="/docs/configuration">configuration reference</Link> for the review policy and
        the <Link href="/docs/agents">agent catalog</Link> for the specialists it can engage.
      </p>
    </article>
  );
}
