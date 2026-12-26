import Link from 'next/link';

type Draft = {
  version: string;
  binding: string;
  summary: string;
  requirements: readonly { text: string; source: string; status: string }[];
  assumptions: string;
  openQuestions: string;
  verifier?: { result: string; details: string } | undefined;
};

type Session = {
  id: string;
  name: string;
  current: string;
  approved?: { version: string; binding: string };
  drafts: readonly Draft[];
};

const firstDraft: Draft = {
  version: '1',
  binding: 'example-binding-v1',
  summary: 'A catalog for the example team.',
  requirements: [
    { text: 'Keep a searchable catalog', source: 'Interview answer, round 1', status: 'Decided' },
  ],
  assumptions: 'The team maintains the catalog.',
  openQuestions: 'Who will maintain the entries?',
  verifier: {
    result: 'Recorded: checked',
    details: 'The recorded check found the decided requirement covered.',
  },
};

const sessions: readonly Session[] = [
  {
    id: 'history',
    name: 'Draft history',
    current: '2',
    approved: { version: '1', binding: 'example-binding-v1' },
    drafts: [
      firstDraft,
      {
        version: '2',
        binding: 'example-binding-v2',
        summary: 'A catalog with a proposed export.',
        requirements: [
          ...firstDraft.requirements,
          {
            text: 'Track catalog changes',
            source: 'Interview answer, round 2',
            status: 'Decided',
          },
          {
            text: 'Add export support',
            source: 'Specialist recommendation, round 2',
            status: 'Proposed',
          },
        ],
        assumptions: 'The team maintains the catalog.',
        openQuestions: 'Which export format is needed?',
        verifier: {
          result: 'Recorded: gaps found',
          details: 'Coverage gap: the decided requirement to track catalog changes has no task.',
        },
      },
    ],
  },
  { id: 'unapproved', name: 'No approval', current: '1', drafts: [firstDraft] },
  {
    id: 'missing-verifier',
    name: 'Missing verifier',
    current: '1',
    drafts: [{ ...firstDraft, verifier: undefined }],
  },
];

export function DraftHistory({
  sessionId,
  version,
}: {
  sessionId?: string | string[] | undefined;
  version?: string | string[] | undefined;
}) {
  const session = sessions.find(
    (item) => item.id === (sessionId === undefined ? 'history' : sessionId),
  );
  const selected = session?.drafts.find(
    (draft) => draft.version === (version === undefined ? session.current : version),
  );
  const isApproved = (draft: Draft) =>
    session?.approved?.version === draft.version && session.approved.binding === draft.binding;

  return (
    <>
      <nav aria-label="Example planning sessions">
        <ul>
          {sessions.map((item) => (
            <li key={item.id}>
              <Link
                href={`/dashboard-preview/planning?session=${item.id}`}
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
          <p>Audience: example team · Write access: not checked · Receipt: none</p>
          <p>
            Current draft: version {session.current} (
            {isApproved(session.drafts.find((draft) => draft.version === session.current)!)
              ? 'approved'
              : 'not approved'}
            )
          </p>
          <p>
            {session.approved
              ? `Approved draft: version ${session.approved.version} · Content binding: ${session.approved.binding}`
              : 'No draft has been approved'}
          </p>
          <nav aria-label="Retained draft versions">
            <ul>
              {session.drafts.map((draft) => (
                <li key={draft.version}>
                  <Link
                    href={`/dashboard-preview/planning?session=${session.id}&version=${draft.version}`}
                    aria-current={selected?.version === draft.version ? 'page' : undefined}
                  >
                    Version {draft.version}
                    {draft.version === session.current ? ' (current)' : ''}
                    {isApproved(draft) ? ' (approved)' : ''}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          {!selected ? (
            <p>Requested draft version is unavailable. Select a retained version.</p>
          ) : (
            <article>
              <h2>Selected draft: version {selected.version}</h2>
              <p>
                {isApproved(selected)
                  ? 'Selected version is approved'
                  : 'Selected version is not approved'}{' '}
                · Content binding: {selected.binding}
              </p>
              <h3>Summary</h3>
              <p>{selected.summary}</p>
              <h3>Requirements register</h3>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Requirement</th>
                    <th scope="col">Source</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.requirements.map((requirement) => (
                    <tr key={requirement.text}>
                      <td>{requirement.text}</td>
                      <td>{requirement.source}</td>
                      <td>{requirement.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3>Assumptions</h3>
              <p>{selected.assumptions}</p>
              <h3>Open questions</h3>
              <p>{selected.openQuestions}</p>
              <h3>Verifier result</h3>
              {selected.verifier ? (
                <p>
                  {selected.verifier.result} · {selected.verifier.details}
                </p>
              ) : (
                <p>No verifier result recorded for this draft</p>
              )}
            </article>
          )}
        </>
      )}
    </>
  );
}
