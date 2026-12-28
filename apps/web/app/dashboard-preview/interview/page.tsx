import Link from 'next/link';

type Question = {
  number: number;
  owner: string;
  prompt: string;
  answer?: string;
  requirement?: { text: string; version: string };
};

type ExampleSession = {
  id: string;
  name: string;
  rounds: readonly { number: number; engagement: string; questions: readonly Question[] }[];
};

const sessions: readonly ExampleSession[] = [
  {
    id: 'history',
    name: 'Draft history',
    rounds: [
      {
        number: 1,
        engagement: 'DocSmith joined to clarify the catalog scope.',
        questions: [
          {
            number: 1,
            owner: 'DocSmith',
            prompt: 'How should the team find entries?',
            answer: 'Search the catalog by name.',
            requirement: { text: 'Keep a searchable catalog', version: '1' },
          },
        ],
      },
      {
        number: 2,
        engagement: 'DataSteward joined to explore catalog changes; DocSmith remained engaged.',
        questions: [
          {
            number: 2,
            owner: 'DataSteward',
            prompt: 'What should happen when entries change?',
            answer: 'Keep a record of catalog changes.',
            requirement: { text: 'Track catalog changes', version: '2' },
          },
        ],
      },
    ],
  },
  {
    id: 'unapproved',
    name: 'No approval',
    rounds: [
      {
        number: 1,
        engagement: 'DocSmith joined to clarify the catalog scope.',
        questions: [
          {
            number: 1,
            owner: 'DocSmith',
            prompt: 'How should the team find entries?',
            answer: 'Find entries by category; treat <script>example</script> as text.',
            requirement: { text: 'Keep a searchable catalog', version: '1' },
          },
        ],
      },
    ],
  },
  {
    id: 'missing-verifier',
    name: 'Missing verifier',
    rounds: [
      {
        number: 1,
        engagement: 'DocSmith joined to clarify the catalog scope.',
        questions: [
          {
            number: 1,
            owner: 'DocSmith',
            prompt: 'How should the team find entries?',
            answer: 'Search the catalog by name.',
            requirement: { text: 'Keep a searchable catalog', version: '1' },
          },
          { number: 2, owner: 'DocSmith', prompt: 'Who will maintain the entries?' },
        ],
      },
    ],
  },
];

export default async function InterviewPage({
  searchParams,
}: {
  searchParams: Promise<{ session?: string | string[] }>;
}) {
  const { session: sessionId } = await searchParams;
  const session = sessions.find(
    (item) => item.id === (sessionId === undefined ? 'history' : sessionId),
  );
  return (
    <main className="shell">
      <h1>Planning interview preview</h1>
      <p>Example data only. This preview does not connect to GitHub or represent your access.</p>
      <nav aria-label="Example interview sessions">
        <ul>
          {sessions.map((item) => (
            <li key={item.id}>
              <Link
                href={`/dashboard-preview/interview?session=${item.id}`}
                aria-current={session?.id === item.id ? 'page' : undefined}
              >
                {item.name}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {!session ? (
        <p>Requested example session is unavailable. Select an example session.</p>
      ) : (
        <>
          <h2>{session.name}</h2>
          {session.rounds.map((round) => (
            <section key={round.number}>
              <h3>Round {round.number}</h3>
              <p>
                <strong>Specialist engagement:</strong> {round.engagement}
              </p>
              {round.questions.map((question) => (
                <article key={question.number}>
                  <h4>
                    Question {question.number}: {question.prompt}
                  </h4>
                  <p>Question owner: {question.owner}</p>
                  <p>Answer: {question.answer ?? 'No answer recorded'}</p>
                  <p>
                    {question.requirement ? (
                      <>
                        Draft requirement:{' '}
                        <Link
                          href={`/dashboard-preview/planning?session=${session.id}&version=${question.requirement.version}`}
                        >
                          {question.requirement.text} (version {question.requirement.version})
                        </Link>
                      </>
                    ) : (
                      'No draft requirement linked'
                    )}
                  </p>
                </article>
              ))}
            </section>
          ))}
        </>
      )}
      <p>
        <Link
          href={
            session
              ? `/dashboard-preview/planning?session=${session.id}`
              : '/dashboard-preview/planning'
          }
        >
          Return to planning preview
        </Link>
      </p>
    </main>
  );
}
