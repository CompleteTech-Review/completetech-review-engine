import { alignFindings, alignmentLabel, missingFindingText, type Assessment } from './alignment';
import styles from './comparison.module.css';

export type { Assessment, Finding } from './alignment';

export function Comparison({ assessments }: { assessments: [Assessment, Assessment] }) {
  const [first, second] = assessments;
  const alignment = alignFindings(assessments);
  if (!alignment.available) {
    return (
      <section aria-labelledby="comparison-findings">
        <h2 id="comparison-findings">Findings comparison</h2>
        <p>{alignment.message}</p>
      </section>
    );
  }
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
      {alignment.rows.size === 0 && <p>No findings reported.</p>}
      {Array.from(alignment.rows, ([id, pair]) => {
        const [left, right] = pair;
        return (
          <article className={styles.finding} key={id}>
            <h3>{(left ?? right)?.title}</h3>
            <p>Finding identity: {id}</p>
            <p className={styles.marker}>{alignmentLabel(pair, first.name, second.name)}</p>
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
                      <p>{missingFindingText(assessment.status)}</p>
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
