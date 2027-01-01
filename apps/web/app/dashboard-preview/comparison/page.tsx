import Link from 'next/link';
import { Comparison, type Assessment } from './comparison';
import { ComparisonExport } from './export';

export const assessments: [Assessment, Assessment] = [
  {
    name: 'Assessment A',
    status: 'Completed',
    policyDecision: 'Human review requested',
    findings: [
      {
        id: 'example-boundary',
        title: 'Check an access boundary',
        vote: 'Agree',
        reason: 'The example check may omit a boundary.',
        evidence: { label: 'Verifier observation A', href: '#verifier-a' },
      },
      {
        id: 'example-naming',
        title: 'Clarify a name',
        vote: 'Agree',
        reason: 'The example name is ambiguous.',
        evidence: null,
      },
    ],
  },
  {
    name: 'Assessment B',
    status: 'Running',
    policyDecision: null,
    findings: [
      {
        id: 'example-boundary',
        title: 'Check an access boundary',
        vote: 'Disagree',
        reason: 'The example includes a separate guard.',
        evidence: { label: 'Verifier observation B', href: '#verifier-b' },
      },
      {
        id: 'example-retry',
        title: 'Consider retry handling',
        vote: 'Abstain',
        reason: 'The example lacks enough context.',
        evidence: null,
      },
    ],
  },
];

export default function ComparisonPage() {
  return (
    <main className="shell">
      <h1>Independent assessment comparison</h1>
      <p>Example data only. This preview does not connect to GitHub or represent your access.</p>
      <Comparison assessments={assessments} />
      <ComparisonExport assessments={assessments} />
      <section aria-labelledby="evidence-heading">
        <h2 id="evidence-heading">Example verifier evidence</h2>
        <h3 id="verifier-a">Verifier observation A</h3>
        <p>A fictional verifier observed that the example boundary needs further inspection.</p>
        <h3 id="verifier-b">Verifier observation B</h3>
        <p>A fictional verifier noted a separate guard in the example.</p>
      </section>
      <p>
        <Link href="/dashboard-preview">Return to dashboard preview</Link>
      </p>
    </main>
  );
}
