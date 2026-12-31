import styles from './result-history.module.css';

type ResultOutcomeView = 'blocking' | 'non_blocking' | 'incomplete';

type HistoricalResultView = {
  readonly id: string;
  readonly agentId: string;
  readonly headSha: string;
  readonly outcome: ResultOutcomeView;
  readonly stale: boolean;
};

export type ResultHistoryView =
  | {
      readonly status: 'available';
      readonly history: readonly HistoricalResultView[];
      readonly conclusion: ResultOutcomeView;
    }
  | {
      readonly status: 'unavailable';
      readonly reason: 'partial_inventory' | 'changed_head' | 'scope_mismatch' | 'read_failed';
    };

const outcomeLabels: Record<ResultOutcomeView, string> = {
  blocking: 'Blocking',
  non_blocking: 'Passing',
  incomplete: 'Incomplete',
};

const unavailableMessages: Record<
  Extract<ResultHistoryView, { status: 'unavailable' }>['reason'],
  string
> = {
  partial_inventory: 'History is incomplete because the inventory is partial.',
  changed_head: 'History is unavailable because the pull request head changed.',
  scope_mismatch: 'History is unavailable because its review scope did not match.',
  read_failed: 'History is unavailable because it could not be read.',
};

/** Render the already projected preview data without deriving a current verdict. */
export function ResultHistoryPreview({ data }: { readonly data: ResultHistoryView }) {
  return (
    <section className={styles.panel} aria-labelledby="result-history-heading">
      <h2 id="result-history-heading">Earlier results</h2>
      {data.status === 'unavailable' ? (
        <p role="status">{unavailableMessages[data.reason]}</p>
      ) : (
        <>
          <p className={styles.conclusion}>
            Provisional conclusion: <strong>{outcomeLabels[data.conclusion]}</strong>
          </p>
          {data.history.length === 0 ? (
            <p>No earlier results are available.</p>
          ) : (
            <ul className={styles.results} aria-label="Earlier review results">
              {data.history.map((result) => (
                <li className={styles.result} key={result.id}>
                  <dl>
                    <div>
                      <dt>Specialist</dt>
                      <dd>{result.agentId}</dd>
                    </div>
                    <div>
                      <dt>Head</dt>
                      <dd>{result.headSha}</dd>
                    </div>
                    <div>
                      <dt>Outcome</dt>
                      <dd>{outcomeLabels[result.outcome]}</dd>
                    </div>
                    <div>
                      <dt>Head status</dt>
                      <dd>
                        <span className={result.stale ? styles.stale : styles.current}>
                          {result.stale ? 'Stale' : 'Current'}
                        </span>
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
