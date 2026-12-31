import Link from 'next/link';
import { AgentSeries } from './agent-series';
import { SuiteResults } from './suite-results';
import styles from './quality.module.css';

type Count = { numerator: number; denominator: number };
type Observation = {
  id: string;
  date: string;
  agents: { name: string; precision: Count; acceptance: Count }[];
  comments: Count;
  falseBlocks: Count;
};
type Series = { preset: string; model: string; revision: string; observations: Observation[] };

// Invented counts only; these are not evaluation receipts or customer data.
const series: Series[] = [
  {
    preset: 'Standard',
    model: 'Atlas',
    revision: '1',
    observations: [
      {
        id: 'standard-v1-feb',
        date: '2026-02-01',
        agents: [
          {
            name: 'Security',
            precision: { numerator: 9, denominator: 11 },
            acceptance: { numerator: 7, denominator: 10 },
          },
        ],
        comments: { numerator: 4, denominator: 3 },
        falseBlocks: { numerator: 1, denominator: 8 },
      },
      {
        id: 'standard-v1-jan',
        date: '2026-01-01',
        agents: [
          {
            name: 'Security',
            precision: { numerator: 8, denominator: 10 },
            acceptance: { numerator: 6, denominator: 8 },
          },
          {
            name: 'Quality',
            precision: { numerator: 4, denominator: 5 },
            acceptance: { numerator: 3, denominator: 4 },
          },
        ],
        comments: { numerator: 3, denominator: 2 },
        falseBlocks: { numerator: 1, denominator: 5 },
      },
    ],
  },
  {
    preset: 'Standard',
    model: 'Atlas',
    revision: '2',
    observations: [
      {
        id: 'standard-v2-feb',
        date: '2026-02-01',
        agents: [
          {
            name: 'Security',
            precision: { numerator: 0, denominator: 0 },
            acceptance: { numerator: 0, denominator: 0 },
          },
        ],
        comments: { numerator: 0, denominator: 0 },
        falseBlocks: { numerator: 0, denominator: 0 },
      },
    ],
  },
  {
    preset: 'Focused',
    model: 'Atlas',
    revision: '1',
    observations: [
      {
        id: 'focused-v1-feb',
        date: '2026-02-01',
        agents: [
          {
            name: 'Quality',
            precision: { numerator: 5, denominator: 6 },
            acceptance: { numerator: 4, denominator: 5 },
          },
        ],
        comments: { numerator: 2, denominator: 3 },
        falseBlocks: { numerator: 0, denominator: 4 },
      },
    ],
  },
];

function metric(count: Count, unit: string, percent = true) {
  const sample = `${count.numerator} / ${count.denominator} ${unit}`;
  if (count.denominator === 0) return `Unavailable (${sample})`;
  const value = count.numerator / count.denominator;
  return `${percent ? `${(value * 100).toFixed(1)}%` : value.toFixed(1)} (${sample})`;
}

function Results({ observation }: { observation: Observation }) {
  return (
    <>
      <ul>
        {observation.agents.map((agent) => (
          <li key={agent.name}>
            <strong>{agent.name}</strong>: Precision {metric(agent.precision, 'findings')};
            Acceptance {metric(agent.acceptance, 'findings')}
          </li>
        ))}
      </ul>
      <p>Comments per pull request: {metric(observation.comments, 'pull requests', false)}</p>
      <p>False-block rate: {metric(observation.falseBlocks, 'clean cases')}</p>
    </>
  );
}

function hasEmptySample(observation: Observation) {
  return (
    observation.comments.denominator === 0 ||
    observation.falseBlocks.denominator === 0 ||
    observation.agents.some(
      (agent) => agent.precision.denominator === 0 || agent.acceptance.denominator === 0,
    )
  );
}

export default function QualityPage() {
  return (
    <main className={`shell ${styles.quality}`}>
      <h1>Review quality preview</h1>
      <p>
        Example data only. These fictional evaluations do not represent live reviews or your access.
      </p>
      <p>Each row is a separate evaluation; percentages are not averaged across runs.</p>
      <section aria-labelledby="trends">
        <h2 id="trends">Evaluation trends by preset and model</h2>
        {series.map((group) => (
          <section
            className={styles.panel}
            key={`${group.preset}-${group.model}-${group.revision}`}
          >
            <h3>
              {group.preset} · {group.model} · revision {group.revision}
            </h3>
            {[...group.observations]
              .sort((a, b) => a.date.localeCompare(b.date))
              .map((observation) => (
                <section className={styles.observation} key={observation.id}>
                  <h4>
                    <time dateTime={observation.date}>{observation.date}</time>
                  </h4>
                  <Results observation={observation} />
                  <p>
                    <a href={`#report-${observation.id}`}>
                      View example report for {observation.date}
                    </a>
                  </p>
                </section>
              ))}
          </section>
        ))}
      </section>
      <section aria-labelledby="reports">
        <h2 id="reports">Example reports</h2>
        {series.flatMap((group) =>
          group.observations.map((observation) => (
            <article id={`report-${observation.id}`} key={observation.id} className={styles.panel}>
              <h3>
                {group.preset} · {group.model} · revision {group.revision} · {observation.date}
              </h3>
              <p>Fictional evaluation report.</p>
              <Results observation={observation} />
              {hasEmptySample(observation) && (
                <p>
                  Metrics with an empty sample are unavailable because their denominator is zero.
                </p>
              )}
            </article>
          )),
        )}
      </section>
      <AgentSeries />
      <SuiteResults />
      <p>
        <Link href="/dashboard-preview">Return to dashboard preview</Link>
      </p>
    </main>
  );
}
