import styles from './comparison.module.css';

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
  const ids = [...new Set([...first.findings, ...second.findings].map((finding) => finding.id))];
  return (
    <section aria-labelledby="comparison-findings">
      <h2>Assessments</h2>
      <div className={styles.columns}>
        {assessments.map((assessment) => (
          <section className={styles.panel} key={assessment.name}>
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
      {ids.length === 0 && <p>No findings reported.</p>}
      {ids.map((id) => {
        const pair = assessments.map((assessment) =>
          assessment.findings.find((item) => item.id === id),
        );
        const [left, right] = pair;
        const overlap = left && right;
        return (
          <article className={styles.finding} key={id}>
            <h3>{(left ?? right)?.title}</h3>
            <p>Finding identity: {id}</p>
            <p className={styles.marker}>
              {overlap ? 'Overlap' : `Only in ${left ? first.name : second.name}`}
              {overlap && left.vote !== right.vote ? ' · Disagreement' : ''}
            </p>
            <div className={styles.columns}>
              {assessments.map((assessment, index) => {
                const finding = pair[index];
                return (
                  <section className={styles.panel} key={assessment.name}>
                    <h4>{assessment.name}</h4>
                    {finding ? (
                      <>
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
                      </>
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
