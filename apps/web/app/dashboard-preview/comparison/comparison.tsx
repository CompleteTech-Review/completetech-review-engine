import styles from './comparison.module.css';
import { alignAssessments, alignmentLabel } from './alignment';

export type Finding = {
  id: string;
  title: string;
  vote: 'Agree' | 'Disagree' | 'Abstain';
  reason: string;
  evidence: { label: string; href: string } | null;
};

export type Assessment = {
  name: string;
  status: 'Completed' | 'Running';
  policyDecision: string | null;
  findings: Finding[];
};

export function Comparison({ assessments }: { assessments: [Assessment, Assessment] }) {
  const [first, second] = assessments;
  const rows = alignAssessments(assessments);
  return (
    <section aria-labelledby="comparison-findings">
      <h2>Assessments</h2>
      <div className={styles.columns}>
        {assessments.map((assessment, index) => (
          <section className={styles.panel} key={index}>
            <h3>{assessment.name}</h3>
            <p>Status: {assessment.status}</p>
            <p>Policy decision: {assessment.policyDecision ?? 'Policy decision unavailable'}</p>
          </section>
        ))}
      </div>
      <h2 id="comparison-findings">Findings comparison</h2>
      <p>
        Matches use the supplied finding identity. An incomplete assessment may report more
        findings.
      </p>
      {rows.length === 0 && <p>No findings reported.</p>}
      {rows.map((row) => {
        const { left, right } = row;
        const representative = left[0] ?? right[0];
        return (
          <article className={styles.finding} key={row.id}>
            <h3>{representative?.title}</h3>
            <p>Finding identity: {row.id}</p>
            <p className={styles.marker}>{alignmentLabel(row, first.name, second.name)}</p>
            <div className={styles.columns}>
              {assessments.map((assessment, index) => {
                const findings = index === 0 ? left : right;
                return (
                  <section className={styles.panel} key={index}>
                    <h4>{assessment.name}</h4>
                    {findings.length > 0 ? (
                      findings.map((finding, findingIndex) => (
                        <div key={`${row.id}-${findingIndex}`}>
                          {findings.length > 1 && <p>Duplicate finding {findingIndex + 1}</p>}
                          <p>Title: {finding.title}</p>
                          <p>Model vote: {finding.vote}</p>
                          <p>Reason: {finding.reason}</p>
                          <p>
                            {finding.evidence ? (
                              <>
                                Verifier evidence:{' '}
                                <a href={finding.evidence.href}>{finding.evidence.label}</a>
                              </>
                            ) : (
                              'Verifier evidence unavailable'
                            )}
                          </p>
                        </div>
                      ))
                    ) : (
                      <p>
                        {assessment.status === 'Completed'
                          ? 'Not reported'
                          : 'Not yet reported; assessment is incomplete'}
                      </p>
                    )}
                  </section>
                );
              })}
            </div>
          </article>
        );
      })}
    </section>
  );
}
